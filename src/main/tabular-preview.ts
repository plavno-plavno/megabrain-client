/**
 * In-memory tabular preview parser (`exceljs` + RFC-4180 CSV/TSV) for Electron `main` process fallback
 * (`space-context-stage-4`). Never writes to disk and enforces strict sheet/row/column caps.
 */
import ExcelJS from "exceljs";
import type {
  ContextTableResponse,
  TablePreviewSheet,
  TabularCellValue,
  TabularFormat,
  TabularRow,
} from "../shared/context.js";

const MAX_PREVIEW_SHEETS = 50;
const MAX_PREVIEW_ROWS = 500;
const MAX_PREVIEW_COLS = 500;
const NUMERIC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function detectFormat(path: string): TabularFormat {
  const lower = path.toLowerCase();
  if (lower.endsWith(".xlsx")) return "xlsx";
  if (lower.endsWith(".tsv")) return "tsv";
  return "csv";
}

function coerceCell(raw: unknown): TabularCellValue {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.toISOString();
  if (typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    if ("result" in o) return coerceCell(o.result);
    if (Array.isArray(o.richText)) {
      return coerceCell(
        o.richText.map((part) => (part && typeof part === "object" ? String((part as { text?: unknown }).text ?? "") : "")).join(""),
      );
    }
    if (typeof o.text === "string") return coerceCell(o.text);
    return null;
  }
  const s = String(raw).trim();
  if (!s) return null;
  const low = s.toLowerCase();
  if (low === "true") return true;
  if (low === "false") return false;
  if (NUMERIC_RE.test(s) && !/^0\d+/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  return s;
}

function uniqueColumnNames(rawHeaders: readonly string[]): string[] {
  const seen = new Map<string, number>();
  const out: string[] = [];
  for (let i = 0; i < Math.min(rawHeaders.length, MAX_PREVIEW_COLS); i += 1) {
    const base = rawHeaders[i]?.trim() || `Column ${i + 1}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    out.push(count === 0 ? base : `${base}_${count + 1}`);
  }
  return out;
}

function detectDelimiter(text: string, format: TabularFormat): "," | ";" | "\t" {
  if (format === "tsv") return "\t";
  const firstLine = text.split(/\r?\n/).find((l) => l.trim().length > 0) ?? "";
  let inQuotes = false;
  const counts: Record<"," | ";" | "\t", number> = { ",": 0, ";": 0, "\t": 0 };
  for (let i = 0; i < firstLine.length; i += 1) {
    const ch = firstLine[i]!;
    if (ch === '"') {
      if (inQuotes && firstLine[i + 1] === '"') i += 1;
      else inQuotes = !inQuotes;
    } else if (!inQuotes && (ch === "," || ch === ";" || ch === "\t")) {
      counts[ch] += 1;
    }
  }
  if (counts["\t"] > counts[","] && counts["\t"] >= counts[";"]) return "\t";
  if (counts[";"] > counts[","]) return ";";
  return ",";
}

function parseDelimitedText(text: string, delimiter: "," | ";" | "\t"): string[][] {
  const clean = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && clean[i + 1] === "\n") i += 1;
      row.push(cell);
      cell = "";
      if (row.some((c) => c.trim().length > 0)) rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((c) => c.trim().length > 0)) rows.push(row);
  }
  return rows;
}

export async function parseTabularPreviewInMain(
  path: string,
  bytes: Uint8Array,
  maxRowsPerSheet = MAX_PREVIEW_ROWS,
): Promise<ContextTableResponse> {
  const format = detectFormat(path);
  const capRows = Math.max(1, Math.min(maxRowsPerSheet, MAX_PREVIEW_ROWS));

  if (format === "csv" || format === "tsv") {
    const text = new TextDecoder("utf-8").decode(bytes);
    const delimiter = detectDelimiter(text, format);
    const matrix = parseDelimitedText(text, delimiter);
    const rawHeader = matrix[0] ?? [];
    const columns = uniqueColumnNames(rawHeader);
    const totalRows = Math.max(0, matrix.length - 1);
    const previewRows: TabularRow[] = [];
    for (let i = 1; i < Math.min(matrix.length, capRows + 1); i += 1) {
      const src = matrix[i] ?? [];
      const obj: TabularRow = {};
      for (let c = 0; c < columns.length; c += 1) {
        obj[columns[c]!] = coerceCell(src[c] ?? null);
      }
      previewRows.push(obj);
    }
    const baseName = path.split("/").pop() ?? path;
    return {
      path,
      format,
      sheets: [
        {
          name: baseName.replace(/\.(csv|tsv)$/i, "") || "Sheet1",
          columns,
          rows: previewRows,
          totalRows,
          truncated: totalRows > previewRows.length,
        },
      ],
    };
  }

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes) as unknown as ArrayBuffer);
  const sheets: TablePreviewSheet[] = [];
  for (const ws of wb.worksheets.slice(0, MAX_PREVIEW_SHEETS)) {
    let headerRowIdx = 0;
    let rawHeaders: string[] = [];
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (headerRowIdx !== 0) return;
      const vals: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        if (colNumber <= MAX_PREVIEW_COLS) {
          const v = coerceCell(cell.value);
          vals[colNumber - 1] = v === null ? "" : String(v);
        }
      });
      if (vals.some((v) => v.trim().length > 0)) {
        headerRowIdx = rowNumber;
        rawHeaders = vals;
      }
    });
    const columns = uniqueColumnNames(rawHeaders);
    const rows: TabularRow[] = [];
    let totalRows = 0;
    if (headerRowIdx > 0 && columns.length > 0) {
      ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (rowNumber <= headerRowIdx) return;
        const obj: TabularRow = {};
        let hasValue = false;
        for (let c = 0; c < columns.length; c += 1) {
          const val = coerceCell(row.getCell(c + 1).value);
          obj[columns[c]!] = val;
          if (val !== null) hasValue = true;
        }
        if (!hasValue) return;
        totalRows += 1;
        if (rows.length < capRows) rows.push(obj);
      });
    }
    sheets.push({
      name: ws.name.slice(0, 200) || `Sheet ${sheets.length + 1}`,
      columns,
      rows,
      totalRows,
      truncated: totalRows > rows.length,
    });
  }

  return { path, format: "xlsx", sheets };
}
