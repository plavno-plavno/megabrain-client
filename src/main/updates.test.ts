import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { channel, signedBytes, startUpdates } from "./updates.js";

const pair = generateKeyPairSync("ed25519");
const pub = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
const runtime = "45.7.0";
const body = "test application";
let profile: string;
function manifest(version = "0.1.10", electron = runtime) {
  const data = { version, electron, size: body.length, sha256: createHash("sha256").update(body).digest("hex") };
  return { ...data, signature: sign(null, signedBytes(data), pair.privateKey).toString("base64") };
}
function launch(base = "0.1.9") {
  return startUpdates(profile, base, runtime, pub);
}
function serve(release = manifest(), data = body) {
  const request = vi.fn().mockResolvedValueOnce(Response.json(release)).mockResolvedValueOnce(new Response(data));
  vi.stubGlobal("fetch", request);
  return request;
}
beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), "meridian-update-"));
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(profile, { recursive: true, force: true });
});

describe("signed application updates", () => {
  it("stages without interrupting the current process and commits on next successful launch", async () => {
    const app = launch();
    const req = serve();
    await app.check();
    expect(req.mock.calls.map(([url]) => url)).toEqual(["latest.json", "0.1.10.asar"].map((name) => channel + "/" + runtime + "/" + name));
    expect(app.root).toBeUndefined();
    const trial = launch();
    expect(trial.version).toBe("0.1.10");
    trial.ready();
    expect(launch().version).toBe("0.1.10");
    expect(launch("0.2.0").root).toBeUndefined();
  });
  it("falls back to the previous offline release after a failed trial", async () => {
    serve();
    await launch().check();
    const app = launch();
    app.ready();
    serve(manifest("0.1.11"));
    await app.check();
    expect(launch().version).toBe("0.1.11");
    const back = launch();
    expect(back.version).toBe("0.1.10");
    back.ready();
    const req = serve(manifest("0.1.11"));
    await back.check();
    expect(req).toHaveBeenCalledTimes(1);
  });
  it.each(["0.1.9", "0.1.8"])("skips replay %s", async (version) => {
    const req = serve(manifest(version));
    await launch().check();
    expect(req).toHaveBeenCalledTimes(1);
  });
  it.each([manifest("0.1.10", "46.0.0"), { ...manifest(), version: "0.1.11" }, manifest("../../other"), { ...manifest(), signature: "" }])(
    "rejects untrusted metadata before download",
    async (release) => {
      const req = serve(release);
      await expect(launch().check()).rejects.toThrow();
      expect(req).toHaveBeenCalledTimes(1);
    },
  );
  it.each(["short", body + "extra", body.toUpperCase()])("rejects changed or incomplete bytes", async (value) => {
    serve(manifest(), value);
    await expect(launch().check()).rejects.toThrow();
    expect(launch().root).toBeUndefined();
  });
  it("rechecks the local payload before executing", async () => {
    serve();
    await launch().check();
    writeFileSync(join(profile, "updates-v1", runtime, "0.1.10.asar"), body.toUpperCase());
    expect(launch().root).toBeUndefined();
  });
  it("keeps the current release when offline", async () => {
    serve();
    await launch().check();
    const app = launch();
    app.ready();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Error("Offline")));
    await expect(app.check()).rejects.toThrow("Offline");
    expect(launch().version).toBe("0.1.10");
  });
});

it("announces only a signed new manifest and allows restart only with verified local bytes", async () => {
  const app = launch();
  const onRelease = vi.fn();
  serve({ ...manifest(), signature: "" });
  await expect(app.check(onRelease)).rejects.toThrow("Untrusted");
  expect(onRelease).not.toHaveBeenCalled();
  serve(manifest(), "truncated");
  await expect(app.check(onRelease)).rejects.toThrow("Invalid");
  expect(onRelease).toHaveBeenCalledWith("0.1.10");
  expect(app.staged("0.1.10")).toBe(false);
  serve();
  await expect(app.check(onRelease)).resolves.toBe("0.1.10");
  expect(app.staged("0.1.10")).toBe(true);
  expect(app.staged("0.1.11")).toBe(false);
  const req = serve();
  await expect(app.check(onRelease)).resolves.toBe("0.1.10");
  expect(req).toHaveBeenCalledTimes(1);
  writeFileSync(join(profile, "updates-v1", runtime, "0.1.10.asar"), body.toUpperCase());
  expect(app.staged("0.1.10")).toBe(false);
});
