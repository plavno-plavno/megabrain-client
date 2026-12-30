// Run with Node 24 on the release machine. Only the output directory is public.
import { extractFile, listPackage } from "@electron/asar";
import { createHash, createPublicKey, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { signedBytes, trusted } from "../src/main/updates.ts";

const [source, output] = process.argv.slice(2);
if (!source || !output || !process.env.MERIDIAN_UPDATE_PRIVATE_KEY) throw Error("Expected app.asar, output directory and MERIDIAN_UPDATE_PRIVATE_KEY");
if (existsSync(source + ".unpacked")) throw Error("External files require a new installer");
const { version } = JSON.parse(extractFile(source, "package.json").toString());
const electron = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).devDependencies.electron;
if (!/^\d+\.\d+\.\d+$/.test(electron)) throw Error("Pin Electron to the exact runtime version");
const key = readFileSync(process.env.MERIDIAN_UPDATE_PRIVATE_KEY);
const pub = createPublicKey(key).export({ type: "spki", format: "pem" }).toString();
if (!extractFile(source, "dist/main/main.cjs").toString().includes(pub.split("\n")[1])) throw Error("Bootstrap key mismatch");
const files = new Set(listPackage(source).map((path) => path.replaceAll("\\", "/")));
for (const file of ["dist/main/application.cjs", "dist/preload/preload.cjs", "dist/executor/executor.cjs", "renderer/out/index.html", "renderer/out/csp.json"]) {
  if (!files.has("/" + file)) throw Error("Missing " + file);
}
const data = readFileSync(source);
const release = { version, electron, size: data.length, sha256: createHash("sha256").update(data).digest("hex") };
const manifest = { ...release, signature: sign(null, signedBytes(release), key).toString("base64") };
if (!trusted(manifest, pub, electron)) throw Error("Invalid release");
const dir = join(output, electron);
mkdirSync(dir, { recursive: true });
const payload = join(dir, version + ".asar");
if (existsSync(payload)) {
  if (!readFileSync(payload).equals(data)) throw Error("Release version already exists");
} else writeFileSync(payload, data, { flag: "wx" });
const latest = join(dir, "latest.json");
writeFileSync(latest + ".tmp", JSON.stringify(manifest) + "\n");
renameSync(latest + ".tmp", latest);
console.log("Signed Meridian", version, "for Electron", electron, release.sha256);
