import { createHash } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import JSZip, { type JSZipObject } from "jszip";
import { DocxKitError } from "./errors.js";
import {
  detectRasterImageMime,
  DOCX_MAX_BYTES,
  DOCX_MAX_COMPRESSION_RATIO,
  DOCX_MAX_IMAGE_BYTES,
  DOCX_MAX_UNCOMPRESSED_BYTES,
  DOCX_MAX_ZIP_ENTRIES,
  DOCX_RATIO_CHECK_MIN_BYTES,
  isSafeDocLink,
  isSafeZipEntryPath,
} from "./sanitize.js";
import {
  BLUEPRINT_ZIP_ENTRY,
  DocBlueprint,
  EmbeddedBlueprintPayload,
  type DocAlign,
  type DocBlock,
  type DocFidelity,
  type DocImportWarning,
  type DocListItem,
  type DocRun,
  type DocTableCell,
  type DocTableRow,
} from "./schema.js";
import { countSections, countWords, estimatePageCount, extractPlainText } from "./stats.js";

export interface ParsedDocx {
  readonly blueprint: DocBlueprint;
  readonly fidelity: DocFidelity;
  readonly warnings: readonly DocImportWarning[];
  readonly plainText: string;
  readonly wordCount: number;
  readonly sectionsCount: number;
  readonly estimatedPages: number;
  readonly size: number;
}

const xmlParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  processEntities: false,
  trimValues: false,
  parseTagValue: false,
});

interface OrderedXmlNode {
  [key: string]: unknown;
  ":@"?: Record<string, string>;
}

function tagNameOf(node: OrderedXmlNode): string | undefined {
  for (const k of Object.keys(node)) {
    if (k !== ":@" && k !== "#text") return k;
  }
  return undefined;
}

function childrenOf(node: OrderedXmlNode, tag: string): OrderedXmlNode[] {
  const v = node[tag];
  return Array.isArray(v) ? (v as OrderedXmlNode[]) : [];
}

function attrsOf(node: OrderedXmlNode): Record<string, string> {
  return node[":@"] ?? {};
}

function findChild(nodes: readonly OrderedXmlNode[], tag: string): OrderedXmlNode | undefined {
  return nodes.find((n) => tag in n);
}

function findChildren(nodes: readonly OrderedXmlNode[], tag: string): OrderedXmlNode[] {
  return nodes.filter((n) => tag in n);
}

function textOfOrdered(nodes: readonly OrderedXmlNode[]): string {
  let out = "";
  for (const n of nodes) {
    if ("#text" in n && typeof n["#text"] === "string") {
      out += n["#text"];
      continue;
    }
    const tag = tagNameOf(n);
    if (!tag) continue;
    if (tag === "w:tab") {
      out += "\t";
    } else if (tag === "w:br" || tag === "w:cr") {
      const brType = attrsOf(n)["@_w:type"];
      if (brType !== "page") out += "\n";
    } else {
      out += textOfOrdered(childrenOf(n, tag));
    }
  }
  return out;
}

function entrySizes(entry: JSZipObject): { compressed: number; uncompressed: number } {
  const internal = entry as unknown as { _data?: { compressedSize?: number; uncompressedSize?: number } };
  const compressed = typeof internal._data?.compressedSize === "number" && Number.isFinite(internal._data.compressedSize) ? internal._data.compressedSize : 0;
  const uncompressed =
    typeof internal._data?.uncompressedSize === "number" && Number.isFinite(internal._data.uncompressedSize) ? internal._data.uncompressedSize : 0;
  return { compressed, uncompressed };
}

interface ZipInternalStream {
  on(event: "data", cb: (chunk: Uint8Array) => void): ZipInternalStream;
  on(event: "error", cb: (err: unknown) => void): ZipInternalStream;
  on(event: "end", cb: () => void): ZipInternalStream;
  pause(): ZipInternalStream;
  resume(): ZipInternalStream;
}

/** Reads a ZIP entry streaming chunk-by-chunk while enforcing cumulative size and ratio limits. */
async function readEntrySafely(
  entry: JSZipObject,
  state: { totalUncompressed: number },
): Promise<Uint8Array> {
  const sizes = entrySizes(entry);
  if (sizes.uncompressed > 0) {
    if (state.totalUncompressed + sizes.uncompressed > DOCX_MAX_UNCOMPRESSED_BYTES) {
      throw new DocxKitError("ZIP_GUARD_EXCEEDED", "zip uncompressed size limit exceeded");
    }
    if (
      sizes.uncompressed > DOCX_RATIO_CHECK_MIN_BYTES &&
      sizes.compressed > 0 &&
      sizes.uncompressed / sizes.compressed > DOCX_MAX_COMPRESSION_RATIO
    ) {
      throw new DocxKitError("ZIP_GUARD_EXCEEDED", "zip compression ratio limit exceeded");
    }
  }

  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let entryBytes = 0;
    let settled = false;
    const stream = (entry as unknown as { internalStream(type: "uint8array"): ZipInternalStream }).internalStream("uint8array");

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      stream.pause();
      reject(err);
    };

    stream
      .on("data", (chunk: Uint8Array) => {
        if (settled) return;
        const u8 = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        entryBytes += u8.byteLength;
        state.totalUncompressed += u8.byteLength;
        if (state.totalUncompressed > DOCX_MAX_UNCOMPRESSED_BYTES) {
          fail(new DocxKitError("ZIP_GUARD_EXCEEDED", "zip uncompressed size limit exceeded"));
          return;
        }
        if (
          entryBytes > DOCX_RATIO_CHECK_MIN_BYTES &&
          sizes.compressed > 0 &&
          entryBytes / sizes.compressed > DOCX_MAX_COMPRESSION_RATIO
        ) {
          fail(new DocxKitError("ZIP_GUARD_EXCEEDED", "zip compression ratio limit exceeded"));
          return;
        }
        chunks.push(u8);
      })
      .on("error", () => {
        fail(new DocxKitError("invalid_docx", "failed to decompress docx archive entry"));
      })
      .on("end", () => {
        if (settled) return;
        settled = true;
        const out = new Uint8Array(entryBytes);
        let offset = 0;
        for (const c of chunks) {
          out.set(c, offset);
          offset += c.byteLength;
        }
        resolve(out);
      })
      .resume();
  });
}

function scanWarningsInXml(nodes: readonly OrderedXmlNode[], warnings: Set<DocImportWarning>): void {
  for (const node of nodes) {
    const tag = tagNameOf(node);
    if (!tag) continue;
    if (tag.startsWith("dgm:")) warnings.add("smartart");
    else if (tag === "wp:anchor" || tag === "v:shape" || tag === "w:pict" || tag === "wps:wsp") warnings.add("floating_shapes");
    else if (tag === "w:ins" || tag === "w:del" || tag === "w:moveFrom" || tag === "w:moveTo" || tag === "w:rPrChange" || tag === "w:pPrChange") {
      warnings.add("track_changes");
    } else if (tag === "w:commentRangeStart" || tag === "w:commentReference") warnings.add("comments");
    else if (
      tag === "m:oMath" ||
      tag === "m:oMathPara" ||
      tag === "o:OLEObject" ||
      tag === "w:object" ||
      tag === "w:footnoteReference" ||
      tag === "w:endnoteReference"
    ) {
      warnings.add("unsupported_elements");
    }
    scanWarningsInXml(childrenOf(node, tag), warnings);
  }
}

function parseRels(xml: string): Map<string, { target: string; type: string; external: boolean }> {
  const out = new Map<string, { target: string; type: string; external: boolean }>();
  try {
    const parsed = xmlParser.parse(xml) as OrderedXmlNode[];
    const root = findChild(parsed, "Relationships");
    if (!root) return out;
    for (const rel of findChildren(childrenOf(root, "Relationships"), "Relationship")) {
      const a = attrsOf(rel);
      const id = a["@_Id"];
      const target = a["@_Target"];
      if (!id || !target) continue;
      out.set(id, {
        target,
        type: a["@_Type"] ?? "",
        external: (a["@_TargetMode"] ?? "").toLowerCase() === "external",
      });
    }
  } catch {
    // ignore malformed rels
  }
  return out;
}

function parseNumberingFormats(xml: string): Map<string, "bullet" | "ordered"> {
  const abstractFormats = new Map<string, "bullet" | "ordered">();
  const numFormats = new Map<string, "bullet" | "ordered">();
  try {
    const parsed = xmlParser.parse(xml) as OrderedXmlNode[];
    const root = findChild(parsed, "w:numbering");
    if (!root) return numFormats;
    const kids = childrenOf(root, "w:numbering");
    for (const an of findChildren(kids, "w:abstractNum")) {
      const aid = attrsOf(an)["@_w:abstractNumId"];
      if (!aid) continue;
      const lvl = findChild(childrenOf(an, "w:abstractNum"), "w:lvl");
      const numFmt = lvl ? findChild(childrenOf(lvl, "w:lvl"), "w:numFmt") : undefined;
      const val = (numFmt ? attrsOf(numFmt)["@_w:val"] : "") ?? "";
      abstractFormats.set(aid, val === "bullet" ? "bullet" : "ordered");
    }
    for (const num of findChildren(kids, "w:num")) {
      const nid = attrsOf(num)["@_w:numId"];
      const ref = findChild(childrenOf(num, "w:num"), "w:abstractNumId");
      const aid = ref ? attrsOf(ref)["@_w:val"] : undefined;
      if (nid && aid) numFormats.set(nid, abstractFormats.get(aid) ?? "bullet");
    }
  } catch {
    // ignore malformed numbering
  }
  return numFormats;
}

function parseStyleHeadings(xml: string): Map<string, 1 | 2 | 3 | 4> {
  const out = new Map<string, 1 | 2 | 3 | 4>();
  try {
    const parsed = xmlParser.parse(xml) as OrderedXmlNode[];
    const root = findChild(parsed, "w:styles");
    if (!root) return out;
    for (const st of findChildren(childrenOf(root, "w:styles"), "w:style")) {
      const id = attrsOf(st)["@_w:styleId"];
      if (!id) continue;
      const stKids = childrenOf(st, "w:style");
      const nameNode = findChild(stKids, "w:name");
      const nameVal = (nameNode ? attrsOf(nameNode)["@_w:val"] : "") ?? "";
      const m = /^heading\s*([1-4])$/i.exec(nameVal) ?? /^Heading([1-4])$/i.exec(id);
      if (m?.[1]) {
        out.set(id, Number(m[1]) as 1 | 2 | 3 | 4);
        continue;
      }
      const pPr = findChild(stKids, "w:pPr");
      const outline = pPr ? findChild(childrenOf(pPr, "w:pPr"), "w:outlineLvl") : undefined;
      const lvl = outline ? Number(attrsOf(outline)["@_w:val"]) : NaN;
      if (Number.isInteger(lvl) && lvl >= 0 && lvl <= 3) {
        out.set(id, (lvl + 1) as 1 | 2 | 3 | 4);
      }
    }
  } catch {
    // ignore malformed styles
  }
  return out;
}

function parseAlign(pPrNodes: readonly OrderedXmlNode[]): DocAlign | undefined {
  const jc = findChild(pPrNodes, "w:jc");
  const val = jc ? attrsOf(jc)["@_w:val"] : undefined;
  switch (val) {
    case "left":
    case "start":
      return "left";
    case "center":
      return "center";
    case "right":
    case "end":
      return "right";
    case "both":
    case "distribute":
      return "justify";
    default:
      return undefined;
  }
}

function isEnabledFlag(rPrNodes: readonly OrderedXmlNode[], tag: string): boolean {
  const el = findChild(rPrNodes, tag);
  if (!el) return false;
  const val = attrsOf(el)["@_w:val"];
  return val !== "0" && val !== "false" && val !== "none";
}

function parseRunNode(
  runNode: OrderedXmlNode,
  linkUrl: string | undefined,
): { run: DocRun | null; hasPageBreak: boolean; imageRelIds: string[] } {
  const kids = childrenOf(runNode, "w:r");
  const rPr = findChild(kids, "w:rPr");
  const rPrKids = rPr ? childrenOf(rPr, "w:rPr") : [];
  let hasPageBreak = false;
  const imageRelIds: string[] = [];

  for (const child of kids) {
    const tag = tagNameOf(child);
    if (tag === "w:br" && attrsOf(child)["@_w:type"] === "page") {
      hasPageBreak = true;
    } else if (tag === "w:drawing") {
      const findBlip = (arr: readonly OrderedXmlNode[]) => {
        for (const n of arr) {
          const t = tagNameOf(n);
          if (!t) continue;
          if (t === "a:blip") {
            const embed = attrsOf(n)["@_r:embed"];
            if (embed) imageRelIds.push(embed);
          }
          findBlip(childrenOf(n, t));
        }
      };
      findBlip(childrenOf(child, "w:drawing"));
    }
  }

  const text = textOfOrdered(kids.filter((k) => !("w:rPr" in k) && !("w:drawing" in k)));
  if (!text) return { run: null, hasPageBreak, imageRelIds };

  const bold = isEnabledFlag(rPrKids, "w:b");
  const italic = isEnabledFlag(rPrKids, "w:i");
  const underline = isEnabledFlag(rPrKids, "w:u");
  const strike = isEnabledFlag(rPrKids, "w:strike") || isEnabledFlag(rPrKids, "w:dstrike");
  const highlight = Boolean(findChild(rPrKids, "w:highlight"));
  const fonts = findChild(rPrKids, "w:rFonts");
  const fontName = fonts ? (attrsOf(fonts)["@_w:ascii"] ?? attrsOf(fonts)["@_w:hAnsi"] ?? "") : "";
  const code = /consolas|courier|mono|menlo/i.test(fontName);

  const run: DocRun = {
    text,
    ...(bold ? { bold: true } : {}),
    ...(italic ? { italic: true } : {}),
    ...(underline ? { underline: true } : {}),
    ...(strike ? { strike: true } : {}),
    ...(code ? { code: true } : {}),
    ...(highlight ? { highlight: true } : {}),
    ...(linkUrl ? { link: linkUrl } : {}),
  };
  return { run, hasPageBreak, imageRelIds };
}

function parseParagraphRuns(
  pKids: readonly OrderedXmlNode[],
  rels: Map<string, { target: string; type: string; external: boolean }>,
  warnings: Set<DocImportWarning>,
): { runs: DocRun[]; hasPageBreak: boolean; imageRelIds: string[] } {
  const runs: DocRun[] = [];
  let hasPageBreak = false;
  const imageRelIds: string[] = [];

  for (const child of pKids) {
    const tag = tagNameOf(child);
    if (tag === "w:r") {
      const r = parseRunNode(child, undefined);
      if (r.hasPageBreak) hasPageBreak = true;
      imageRelIds.push(...r.imageRelIds);
      if (r.run) runs.push(r.run);
    } else if (tag === "w:hyperlink") {
      const rid = attrsOf(child)["@_r:id"];
      const rel = rid ? rels.get(rid) : undefined;
      let linkUrl: string | undefined;
      if (rel?.target) {
        if (isSafeDocLink(rel.target)) {
          linkUrl = rel.target.trim();
        } else {
          warnings.add("unsupported_elements");
        }
      }
      for (const hr of findChildren(childrenOf(child, "w:hyperlink"), "w:r")) {
        const r = parseRunNode(hr, linkUrl);
        if (r.hasPageBreak) hasPageBreak = true;
        imageRelIds.push(...r.imageRelIds);
        if (r.run) runs.push(r.run);
      }
    } else if (tag === "w:ins") {
      for (const ir of findChildren(childrenOf(child, "w:ins"), "w:r")) {
        const r = parseRunNode(ir, undefined);
        if (r.run) runs.push(r.run);
      }
    }
  }

  return { runs, hasPageBreak, imageRelIds };
}

function extractHeaderFooterText(xml: string): string | undefined {
  try {
    const parsed = xmlParser.parse(xml) as OrderedXmlNode[];
    const root = findChild(parsed, "w:hdr") ?? findChild(parsed, "w:ftr");
    if (!root) return undefined;
    const tag = tagNameOf(root)!;
    const text = textOfOrdered(childrenOf(root, tag)).trim();
    return text ? text.slice(0, 500) : undefined;
  } catch {
    return undefined;
  }
}

function parsePageSetup(bodyKids: readonly OrderedXmlNode[]): DocBlueprint["page"] {
  const sectPr = findChild(bodyKids, "w:sectPr");
  if (!sectPr) return { size: "A4", orientation: "portrait", margins: "normal" };
  const sKids = childrenOf(sectPr, "w:sectPr");
  const pgSz = findChild(sKids, "w:pgSz");
  const pgMar = findChild(sKids, "w:pgMar");
  const w = pgSz ? Number(attrsOf(pgSz)["@_w:w"]) : NaN;
  const h = pgSz ? Number(attrsOf(pgSz)["@_w:h"]) : NaN;
  const orient = pgSz ? attrsOf(pgSz)["@_w:orient"] : undefined;
  const orientation = orient === "landscape" || (Number.isFinite(w) && Number.isFinite(h) && w > h) ? "landscape" : "portrait";
  const shortSide = Number.isFinite(w) && Number.isFinite(h) ? Math.min(w, h) : 11906;
  const size = Math.abs(shortSide - 12240) < Math.abs(shortSide - 11906) ? "Letter" : "A4";
  const leftMar = pgMar ? Number(attrsOf(pgMar)["@_w:left"]) : NaN;
  const margins = Number.isFinite(leftMar) ? (leftMar <= 950 ? "narrow" : leftMar >= 1850 ? "wide" : "normal") : "normal";
  return { size, orientation, margins };
}

/**
 * Safely parses a `.docx` buffer with ZIP-bomb guards, path traversal checks, and lossless `megabrain/blueprint.json`
 * verification (`documentXmlSha256`), falling back to DOM-free OOXML import with typed `warnings[]`.
 */
export async function parseDocx(bytes: Uint8Array): Promise<ParsedDocx> {
  if (bytes.byteLength > DOCX_MAX_BYTES) {
    throw new DocxKitError("DOC_TOO_LARGE", `docx exceeds 10 MiB limit (${bytes.byteLength} bytes)`);
  }
  if (
    bytes.byteLength < 4 ||
    bytes[0] !== 0x50 ||
    bytes[1] !== 0x4b ||
    bytes[2] !== 0x03 ||
    bytes[3] !== 0x04
  ) {
    throw new DocxKitError("invalid_docx", "not a valid ZIP/DOCX archive");
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new DocxKitError("invalid_docx", "corrupted ZIP archive");
  }

  const entryNames = Object.keys(zip.files);
  if (entryNames.length > DOCX_MAX_ZIP_ENTRIES) {
    throw new DocxKitError("ZIP_GUARD_EXCEEDED", `archive contains too many entries (${entryNames.length})`);
  }
  for (const name of entryNames) {
    if (!isSafeZipEntryPath(name)) {
      throw new DocxKitError("ZIP_GUARD_EXCEEDED", `unsafe zip entry path: ${name}`);
    }
  }

  const docXmlEntry = zip.file("word/document.xml");
  if (!docXmlEntry || docXmlEntry.dir) {
    throw new DocxKitError("invalid_docx", "missing word/document.xml");
  }

  const guardState = { totalUncompressed: 0 };
  const docXmlBytes = await readEntrySafely(docXmlEntry, guardState);
  const docXmlSha256 = createHash("sha256").update(docXmlBytes).digest("hex");

  // Lossless branch: embedded `megabrain/blueprint.json` with exact `word/document.xml` hash match.
  const bpEntry = zip.file(BLUEPRINT_ZIP_ENTRY);
  if (bpEntry && !bpEntry.dir) {
    try {
      const bpBytes = await readEntrySafely(bpEntry, guardState);
      const rawPayload: unknown = JSON.parse(new TextDecoder("utf-8").decode(bpBytes));
      const parsedPayload = EmbeddedBlueprintPayload.safeParse(rawPayload);
      if (parsedPayload.success && parsedPayload.data.documentXmlSha256.toLowerCase() === docXmlSha256.toLowerCase()) {
        const blueprint = parsedPayload.data.blueprint;
        const plainText = extractPlainText(blueprint);
        const wordCount = countWords(plainText);
        const sectionsCount = countSections(blueprint);
        const estimatedPages = estimatePageCount(blueprint, wordCount);
        return {
          blueprint,
          fidelity: "lossless",
          warnings: [],
          plainText,
          wordCount,
          sectionsCount,
          estimatedPages,
          size: bytes.byteLength,
        };
      }
    } catch (e) {
      if (e instanceof DocxKitError && e.code === "ZIP_GUARD_EXCEEDED") throw e;
      // Malformed embedded blueprint falls back to OOXML import below.
    }
  }

  // Imported branch: parse OOXML DOM-free with `fast-xml-parser` (`processEntities: false`).
  const warnings = new Set<DocImportWarning>();
  for (const name of entryNames) {
    if (/^word\/diagrams\//i.test(name)) warnings.add("smartart");
    if (/^word\/.*vbaProject\.bin$/i.test(name) || /^word\/.*\.bin$/i.test(name)) warnings.add("macros");
    if (/^word\/comments\.xml$/i.test(name)) warnings.add("comments");
  }

  const readOptionalUtf8 = async (path: string): Promise<string | undefined> => {
    const entry = zip.file(path);
    if (!entry || entry.dir) return undefined;
    const data = await readEntrySafely(entry, guardState);
    return new TextDecoder("utf-8").decode(data);
  };

  const docXmlText = new TextDecoder("utf-8").decode(docXmlBytes);
  let docOrdered: OrderedXmlNode[];
  try {
    docOrdered = xmlParser.parse(docXmlText) as OrderedXmlNode[];
  } catch {
    throw new DocxKitError("invalid_docx", "malformed word/document.xml");
  }
  scanWarningsInXml(docOrdered, warnings);

  const relsXml = await readOptionalUtf8("word/_rels/document.xml.rels");
  const rels = relsXml ? parseRels(relsXml) : new Map();

  const stylesXml = await readOptionalUtf8("word/styles.xml");
  const styleHeadings = stylesXml ? parseStyleHeadings(stylesXml) : new Map<string, 1 | 2 | 3 | 4>();

  const numberingXml = await readOptionalUtf8("word/numbering.xml");
  const numberingFormats = numberingXml ? parseNumberingFormats(numberingXml) : new Map<string, "bullet" | "ordered">();

  // Read optional first header/footer XML parts.
  const headerEntryName = entryNames.find((n) => /^word\/header\d*\.xml$/i.test(n));
  const footerEntryName = entryNames.find((n) => /^word\/footer\d*\.xml$/i.test(n));
  const headerText = headerEntryName ? extractHeaderFooterText((await readOptionalUtf8(headerEntryName)) ?? "") : undefined;
  const footerText = footerEntryName ? extractHeaderFooterText((await readOptionalUtf8(footerEntryName)) ?? "") : undefined;

  // Load raster media on demand by relationship ID.
  const mediaCache = new Map<string, string | null>();
  const resolveImageDataUri = async (relId: string): Promise<string | null> => {
    if (mediaCache.has(relId)) return mediaCache.get(relId) ?? null;
    const rel = rels.get(relId);
    if (!rel || rel.external) {
      warnings.add("unsupported_elements");
      mediaCache.set(relId, null);
      return null;
    }
    const normalized = rel.target.startsWith("word/") ? rel.target : `word/${rel.target.replace(/^\/+/, "")}`;
    if (!isSafeZipEntryPath(normalized)) {
      warnings.add("unsupported_elements");
      mediaCache.set(relId, null);
      return null;
    }
    const mediaEntry = zip.file(normalized);
    if (!mediaEntry || mediaEntry.dir) {
      mediaCache.set(relId, null);
      return null;
    }
    const imgData = await readEntrySafely(mediaEntry, guardState);
    const mime = detectRasterImageMime(imgData);
    if (!mime || imgData.byteLength > DOCX_MAX_IMAGE_BYTES) {
      warnings.add("unsupported_elements");
      mediaCache.set(relId, null);
      return null;
    }
    const dataUri = `data:${mime};base64,${Buffer.from(imgData).toString("base64")}`;
    mediaCache.set(relId, dataUri);
    return dataUri;
  };

  const docRoot = findChild(docOrdered, "w:document");
  const bodyNode = docRoot ? findChild(childrenOf(docRoot, "w:document"), "w:body") : undefined;
  if (!bodyNode) {
    throw new DocxKitError("invalid_docx", "word/document.xml has no w:body");
  }
  const bodyKids = childrenOf(bodyNode, "w:body");
  const page = parsePageSetup(bodyKids);

  const blocks: DocBlock[] = [];
  let nextBlockNum = 1;
  const nextId = () => `b_${nextBlockNum++}`;

  const pushBlock = (b: DocBlock) => {
    if (blocks.length < 2000) blocks.push(b);
  };

  for (const child of bodyKids) {
    const tag = tagNameOf(child);
    if (tag === "w:p") {
      const pKids = childrenOf(child, "w:p");
      const pPr = findChild(pKids, "w:pPr");
      const pPrKids = pPr ? childrenOf(pPr, "w:pPr") : [];
      const align = parseAlign(pPrKids);
      const pStyle = findChild(pPrKids, "w:pStyle");
      const styleId = pStyle ? attrsOf(pStyle)["@_w:val"] : undefined;
      const numPr = findChild(pPrKids, "w:numPr");

      const { runs, hasPageBreak, imageRelIds } = parseParagraphRuns(pKids, rels, warnings);

      // Handle embedded images inside paragraph.
      for (const rid of imageRelIds) {
        const dataUri = await resolveImageDataUri(rid);
        if (dataUri) {
          pushBlock({ id: nextId(), type: "image", dataUri, widthPct: 75, align: "center" });
        }
      }

      // Check for heading style.
      const headingLevel =
        (styleId ? styleHeadings.get(styleId) : undefined) ??
        (styleId && /^Heading([1-4])$/i.test(styleId) ? (Number(styleId.slice(-1)) as 1 | 2 | 3 | 4) : undefined);

      if (headingLevel) {
        if (runs.length > 0) {
          pushBlock({ id: nextId(), type: "heading", level: headingLevel, runs, ...(align ? { align } : {}) });
        }
      } else if (numPr) {
        const numIdNode = findChild(childrenOf(numPr, "w:numPr"), "w:numId");
        const numId = numIdNode ? attrsOf(numIdNode)["@_w:val"] : undefined;
        const kind = (numId ? numberingFormats.get(numId) : undefined) ?? "bullet";
        const blockType = kind === "ordered" ? "orderedList" : "bulletList";
        const item: DocListItem = { runs: runs.length > 0 ? runs : [{ text: "" }] };
        const prev = blocks[blocks.length - 1];
        if (prev && prev.type === blockType) {
          prev.items.push(item);
        } else {
          pushBlock({ id: nextId(), type: blockType, items: [item] });
        }
      } else if (runs.length > 0) {
        const fullText = runs.map((r) => r.text).join("");
        if (/^(☑|☐)\s/.test(fullText)) {
          const checked = fullText.startsWith("☑");
          const trimmedRuns = runs.map((r, i) => (i === 0 ? { ...r, text: r.text.replace(/^(☑|☐)\s*/, "") } : r));
          const prev = blocks[blocks.length - 1];
          if (prev && prev.type === "taskList") {
            prev.items.push({ checked, runs: trimmedRuns });
          } else {
            pushBlock({ id: nextId(), type: "taskList", items: [{ checked, runs: trimmedRuns }] });
          }
        } else if (styleId && /quote/i.test(styleId)) {
          pushBlock({ id: nextId(), type: "blockquote", runs });
        } else {
          pushBlock({ id: nextId(), type: "paragraph", runs, ...(align ? { align } : {}) });
        }
      } else {
        // Horizontal rule check (paragraph with bottom border and no text).
        const pBdr = findChild(pPrKids, "w:pBdr");
        const hasBottomBorder = pBdr ? Boolean(findChild(childrenOf(pBdr, "w:pBdr"), "w:bottom")) : false;
        if (hasBottomBorder && !hasPageBreak) {
          pushBlock({ id: nextId(), type: "horizontalRule" });
        }
      }

      if (hasPageBreak) {
        pushBlock({ id: nextId(), type: "pageBreak" });
      }
    } else if (tag === "w:tbl") {
      const tblKids = childrenOf(child, "w:tbl");
      const trNodes = findChildren(tblKids, "w:tr");
      const rows: DocTableRow[] = [];
      let headerRow = false;

      trNodes.forEach((tr, rowIdx) => {
        const trKids = childrenOf(tr, "w:tr");
        const trPr = findChild(trKids, "w:trPr");
        if (rowIdx === 0 && trPr && findChild(childrenOf(trPr, "w:trPr"), "w:tblHeader")) {
          headerRow = true;
        }
        const cells: DocTableCell[] = [];
        for (const tc of findChildren(trKids, "w:tc")) {
          const tcKids = childrenOf(tc, "w:tc");
          const tcPr = findChild(tcKids, "w:tcPr");
          const tcPrKids = tcPr ? childrenOf(tcPr, "w:tcPr") : [];
          const gridSpanNode = findChild(tcPrKids, "w:gridSpan");
          const colSpan = gridSpanNode ? Number(attrsOf(gridSpanNode)["@_w:val"]) : undefined;
          const shdNode = findChild(tcPrKids, "w:shd");
          const rawFill = shdNode ? attrsOf(shdNode)["@_w:fill"] : undefined;
          const shading = rawFill && /^[0-9a-fA-F]{6}$/.test(rawFill) && rawFill.toLowerCase() !== "ffffff" ? rawFill : undefined;

          const cellRuns: DocRun[] = [];
          let cellAlign: DocAlign | undefined;
          for (const p of findChildren(tcKids, "w:p")) {
            const pk = childrenOf(p, "w:p");
            if (!cellAlign) {
              const pPr = findChild(pk, "w:pPr");
              if (pPr) cellAlign = parseAlign(childrenOf(pPr, "w:pPr"));
            }
            const parsedP = parseParagraphRuns(pk, rels, warnings);
            if (cellRuns.length > 0 && parsedP.runs.length > 0) cellRuns.push({ text: "\n" });
            cellRuns.push(...parsedP.runs);
          }
          cells.push({
            runs: cellRuns.length > 0 ? cellRuns : [{ text: "" }],
            ...(cellAlign ? { align: cellAlign } : {}),
            ...(colSpan && Number.isInteger(colSpan) && colSpan > 1 && colSpan <= 30 ? { colSpan } : {}),
            ...(shading ? { shading } : {}),
          });
        }
        if (cells.length > 0) rows.push({ cells });
      });

      if (rows.length > 0) {
        pushBlock({
          id: nextId(),
          type: "table",
          headerRow,
          rows,
        });
      }
    }
  }

  if (blocks.length === 0) {
    blocks.push({ id: "b_1", type: "paragraph", runs: [{ text: "" }] });
  }

  const firstHeading = blocks.find((b) => b.type === "heading");
  const inferredTitle =
    firstHeading && firstHeading.type === "heading"
      ? firstHeading.runs
          .map((r) => r.text)
          .join("")
          .trim()
          .slice(0, 500) || undefined
      : undefined;

  const blueprint = DocBlueprint.parse({
    version: 1,
    meta: inferredTitle ? { title: inferredTitle } : {},
    page,
    headerFooter: {
      ...(headerText ? { headerText } : {}),
      ...(footerText ? { footerText } : {}),
    },
    theme: "corporate",
    blocks,
  });

  const plainText = extractPlainText(blueprint);
  const wordCount = countWords(plainText);
  const sectionsCount = countSections(blueprint);
  const estimatedPages = estimatePageCount(blueprint, wordCount);

  return {
    blueprint,
    fidelity: "imported",
    warnings: Array.from(warnings),
    plainText,
    wordCount,
    sectionsCount,
    estimatedPages,
    size: bytes.byteLength,
  };
}
