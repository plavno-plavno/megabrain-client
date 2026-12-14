import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { PAGE_PREVIEW_MAX_BYTES } from "../shared/page-agent.js";
import type { UiEvent } from "../shared/ui.js";
import { buildCsp } from "./csp.js";
import {
  computeDipBounds,
  PAGE_PREVIEW_CSP,
  PAGE_PREVIEW_SCHEME,
  PagePreviewManager,
  type PagePreviewElectronAdapter,
  type PreviewDebuggerLike,
  type PreviewSessionLike,
  type PreviewViewLike,
  type PreviewWebContentsLike,
  type PreviewWindowLike,
} from "./page-preview.js";

class Emitter {
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  on(event: string, fn: (...args: unknown[]) => void): this {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(fn);
    return this;
  }
  removeListener(event: string, fn: (...args: unknown[]) => void): this {
    this.listeners.get(event)?.delete(fn);
    return this;
  }
  emit(event: string, ...args: unknown[]): void {
    for (const fn of [...(this.listeners.get(event) ?? [])]) fn(...args);
  }
}

interface MockSessionState {
  partition: string;
  cache?: boolean;
  protocolHandler?: (req: Request) => Response | Promise<Response>;
  protocolUnhandled: boolean;
  clearedStorage: boolean;
  beforeRequest?: (details: { url: string }, cb: (r: { cancel?: boolean }) => void) => void;
  permReqHandler?: ((wc: unknown, perm: string, cb: (ok: boolean) => void) => void) | null;
  permCheckHandler?: (() => boolean) | null;
  emitter: Emitter;
  ses: PreviewSessionLike;
}

interface MockViewState {
  options: Electron.WebContentsViewConstructorOptions;
  id: number;
  destroyed: boolean;
  visible: boolean;
  bounds?: { x: number; y: number; width: number; height: number };
  focused: number;
  crashed: number;
  closed: number;
  loadedUrls: string[];
  windowOpenHandler?: (details: { url: string }) => { action: "deny" };
  emitter: Emitter;
  dbgEmitter: Emitter;
  dbgAttached: boolean;
  cdpCalls: { method: string; params?: Record<string, unknown> }[];
  tickValue: number;
  stallTicks: boolean;
  view: PreviewViewLike;
}

function createHarness(opts: { html?: Uint8Array; hangTimeoutMs?: number; heartbeatIntervalMs?: number; zoom?: number } = {}) {
  const htmlBytes = opts.html ?? Buffer.from("<!doctype html><html><body><h1>Slide 1</h1></body></html>");
  const sessions: MockSessionState[] = [];
  const views: MockViewState[] = [];
  const events: UiEvent[] = [];
  const childViews: PreviewViewLike[] = [];
  const winEmitter = new Emitter();
  const winWcEmitter = new Emitter();
  let zoomFactor = opts.zoom ?? 1;
  let contentSize = { x: 0, y: 0, width: 1200, height: 800 };
  let nextWcId = 100;
  let mainFocusCount = 0;

  const win: PreviewWindowLike = {
    isDestroyed: () => false,
    getContentBounds: () => contentSize,
    contentView: {
      addChildView: (v) => childViews.push(v),
      removeChildView: (v) => {
        const idx = childViews.indexOf(v);
        if (idx >= 0) childViews.splice(idx, 1);
      },
    },
    webContents: {
      getZoomFactor: () => zoomFactor,
      focus: () => {
        mainFocusCount += 1;
      },
      on: (ev, fn) => winWcEmitter.on(ev, fn),
      removeListener: (ev, fn) => winWcEmitter.removeListener(ev, fn),
    },
    on: (ev, fn) => winEmitter.on(ev, fn),
    removeListener: (ev, fn) => winEmitter.removeListener(ev, fn),
  };

  const electron: PagePreviewElectronAdapter = {
    fromPartition(partition, pOpts) {
      const em = new Emitter();
      const st: MockSessionState = {
        partition,
        cache: pOpts?.cache,
        protocolUnhandled: false,
        clearedStorage: false,
        emitter: em,
        ses: {
          protocol: {
            handle: (_scheme, handler) => {
              st.protocolHandler = handler;
            },
            unhandle: () => {
              st.protocolUnhandled = true;
            },
          },
          webRequest: {
            onBeforeRequest: (_filter, listener) => {
              st.beforeRequest = listener;
            },
          },
          setPermissionRequestHandler: (h) => {
            st.permReqHandler = h;
          },
          setPermissionCheckHandler: (h) => {
            st.permCheckHandler = h;
          },
          on: (ev, fn) => em.on(ev, fn as (...a: unknown[]) => void),
          clearStorageData: async () => {
            st.clearedStorage = true;
          },
        },
      };
      sessions.push(st);
      return st.ses;
    },
    createView(options) {
      const em = new Emitter();
      const dbgEm = new Emitter();
      const id = ++nextWcId;
      const st: MockViewState = {
        options,
        id,
        destroyed: false,
        visible: false,
        focused: 0,
        crashed: 0,
        closed: 0,
        loadedUrls: [],
        emitter: em,
        dbgEmitter: dbgEm,
        dbgAttached: false,
        cdpCalls: [],
        tickValue: 1,
        stallTicks: false,
        view: null as unknown as PreviewViewLike,
      };
      const dbg: PreviewDebuggerLike = {
        attach: () => {
          st.dbgAttached = true;
        },
        isAttached: () => st.dbgAttached,
        detach: () => {
          st.dbgAttached = false;
        },
        on: (ev, fn) => dbgEm.on(ev, fn),
        sendCommand: async (method, params) => {
          st.cdpCalls.push({ method, params });
          if (method === "Runtime.evaluate") {
            const val = st.stallTicks ? st.tickValue : ++st.tickValue;
            return { result: { value: val } };
          }
          return {};
        },
      };
      const wc: PreviewWebContentsLike = {
        id,
        debugger: dbg,
        loadURL: async (url) => {
          st.loadedUrls.push(url);
        },
        focus: () => {
          st.focused += 1;
        },
        close: () => {
          st.closed += 1;
          st.destroyed = true;
        },
        isDestroyed: () => st.destroyed,
        forcefullyCrashRenderer: () => {
          st.crashed += 1;
          em.emit("render-process-gone", {}, { reason: "killed" });
        },
        setWindowOpenHandler: (h) => {
          st.windowOpenHandler = h;
        },
        on: (ev, fn) => em.on(ev, fn),
        removeListener: (ev, fn) => em.removeListener(ev, fn),
      };
      st.view = {
        webContents: wc,
        setBounds: (b) => {
          st.bounds = b;
        },
        setVisible: (v) => {
          st.visible = v;
        },
      };
      views.push(st);
      return st.view;
    },
  };

  const downloadHtml = vi.fn(async () => new Uint8Array(htmlBytes));
  const manager = new PagePreviewManager({
    getMainWindow: () => win,
    downloadHtml,
    emit: (e) => events.push(e),
    preloadPath: "/app/dist/preload/page-preview-preload.cjs",
    electron,
    electronVersion: "45.7.0",
    hangTimeoutMs: opts.hangTimeoutMs ?? 80,
    heartbeatIntervalMs: opts.heartbeatIntervalMs ?? 20,
  });

  return {
    manager,
    sessions,
    views,
    events,
    childViews,
    downloadHtml,
    getMainFocusCount: () => mainFocusCount,
    setZoom: (z: number) => {
      zoomFactor = z;
      winWcEmitter.emit("zoom-changed");
    },
    setContentSize: (width: number, height: number) => {
      contentSize = { x: 0, y: 0, width, height };
      winEmitter.emit("resize");
    },
  };
}

describe("PagePreviewManager (isolated WebContentsView)", () => {
  it("html-page-preview: Рендеринг автономного HTML-артефакта без iframe и без ослабления CSP", async () => {
    const html = Buffer.from("<!doctype html><html><body><h1>Отчёт</h1></body></html>");
    const expectedSha256 = createHash("sha256").update(html).digest("hex");
    const h = createHarness({ html });

    const opened = await h.manager.open({ path: "artifacts/page-builder/r1/deck.html", expectedSha256 });
    expect(opened.electronVersion).toBe("45.7.0");
    expect(opened.sha256).toBe(expectedSha256);
    expect(opened.bytes).toBe(html.byteLength);

    // Main app CSP remains untouched and strict.
    const appCsp = buildCsp([]);
    expect(appCsp).toContain("default-src 'none'");
    expect(appCsp).toContain("frame-src 'none'");
    expect(appCsp).toContain("img-src 'self' data:");

    // Served from memory via custom agent-page://<previewId>/index.html with strict response CSP.
    const ses = h.sessions[0]!;
    expect(ses.partition).toBe(`page-preview-${opened.previewId}`);
    expect(ses.partition.startsWith("persist:")).toBe(false);
    expect(ses.cache).toBe(false);

    const okRes = await ses.protocolHandler!(new Request(`${PAGE_PREVIEW_SCHEME}://${opened.previewId}/index.html`));
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(okRes.headers.get("content-security-policy")).toBe(PAGE_PREVIEW_CSP);
    expect(okRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await okRes.text()).toContain("<h1>Отчёт</h1>");

    const foreignHost = await ses.protocolHandler!(new Request(`${PAGE_PREVIEW_SCHEME}://other-host/index.html`));
    expect(foreignHost.status).toBe(403);
    const missingPath = await ses.protocolHandler!(new Request(`${PAGE_PREVIEW_SCHEME}://${opened.previewId}/secret.js`));
    expect(missingPath.status).toBe(404);

    await h.manager.closeAll();
  });

  it("html-page-preview: Изоляция хранилища и процесса между предпросмотрами и клиентом", async () => {
    const h = createHarness();
    const first = await h.manager.open({ path: "artifacts/r/one.html" });
    const second = await h.manager.open({ path: "artifacts/r/two.html" });

    expect(first.previewId).not.toBe(second.previewId);
    expect(h.sessions[0]!.partition).not.toBe(h.sessions[1]!.partition);
    expect(h.sessions[0]!.clearedStorage).toBe(true);
    expect(h.sessions[0]!.protocolUnhandled).toBe(true);
    expect(h.views[0]!.closed).toBe(1);

    const wp = h.views[1]!.options.webPreferences!;
    expect(wp.sandbox).toBe(true);
    expect(wp.contextIsolation).toBe(true);
    expect(wp.nodeIntegration).toBe(false);
    expect(wp.nodeIntegrationInWorker).toBe(false);
    expect(wp.nodeIntegrationInSubFrames).toBe(false);
    expect(wp.webSecurity).toBe(true);
    expect(wp.webviewTag).toBe(false);

    // Preload script never uses contextBridge and exposes zero globals.
    const preloadSrc = readFileSync(new URL("../preload/page-preview-preload.ts", import.meta.url), "utf8");
    const preloadCode = preloadSrc.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(preloadCode).not.toContain("contextBridge");
    expect(preloadCode).not.toContain("exposeInMainWorld");
    expect(preloadCode).toContain("e.isTrusted");

    await h.manager.closeAll();
  });

  it("html-page-preview: Отклонение HTML сверх лимита 10 МБ или с несовпадающим SHA-256", async () => {
    const tooLarge = new Uint8Array(PAGE_PREVIEW_MAX_BYTES + 1);
    const hLarge = createHarness({ html: tooLarge });
    await expect(hLarge.manager.open({ path: "artifacts/r/huge.html" })).rejects.toMatchObject({ code: "too_large" });
    expect(hLarge.views).toHaveLength(0);

    const hBadHash = createHarness({ html: Buffer.from("<h1>Real</h1>") });
    await expect(hBadHash.manager.open({ path: "artifacts/r/deck.html", expectedSha256: "f".repeat(64) })).rejects.toMatchObject({
      code: "integrity_mismatch",
    });
    expect(hBadHash.views).toHaveLength(0);

    await expect(hBadHash.manager.open({ path: "docs/notes.md" })).rejects.toMatchObject({ code: "unsupported" });
  });

  it("html-page-preview: Блокировка внешних сетевых запросов при работе встроенных data и blob ресурсов", async () => {
    const h = createHarness();
    await h.manager.open({ path: "artifacts/r/hostile.html" });
    const ses = h.sessions[0]!;
    const cancels: boolean[] = [];
    for (const url of ["https://example.com/api", "http://127.0.0.1:8080/leak", "wss://evil.test/ws", "file:///etc/passwd"]) {
      ses.beforeRequest!({ url }, (r) => cancels.push(Boolean(r.cancel)));
    }
    expect(cancels).toEqual([true, true, true, true]);
    expect(h.manager.getActiveDebugInfo()?.blockedRequests).toBe(4);
    expect(PAGE_PREVIEW_CSP).toContain("img-src data: blob:");
    expect(PAGE_PREVIEW_CSP).toContain("font-src data:");
    expect(PAGE_PREVIEW_CSP).toContain("connect-src 'none'");
    await h.manager.closeAll();
  });

  it("html-page-preview: Блокировка window.open, навигации наружу, скачиваний и разрешений ОС", async () => {
    const h = createHarness();
    const opened = await h.manager.open({ path: "artifacts/r/hostile.html" });
    const ses = h.sessions[0]!;
    const view = h.views[0]!;

    // Permissions denied.
    let permGranted: boolean | undefined;
    ses.permReqHandler!({}, "media", (ok) => (permGranted = ok));
    expect(permGranted).toBe(false);
    expect(ses.permCheckHandler!()).toBe(false);

    // Downloads prevented.
    const dlEv = { preventDefault: vi.fn() };
    ses.emitter.emit("will-download", dlEv);
    expect(dlEv.preventDefault).toHaveBeenCalledTimes(1);

    // window.open denied.
    expect(view.windowOpenHandler!({ url: "https://example.com" })).toEqual({ action: "deny" });

    // External navigation & redirect cancelled, same-origin allowed.
    const extNav = { preventDefault: vi.fn() };
    view.emitter.emit("will-navigate", extNav, "https://example.com/phish");
    expect(extNav.preventDefault).toHaveBeenCalledTimes(1);

    const sameNav = { preventDefault: vi.fn() };
    view.emitter.emit("will-navigate", sameNav, `${PAGE_PREVIEW_SCHEME}://${opened.previewId}/index.html`);
    expect(sameNav.preventDefault).not.toHaveBeenCalled();

    const extRedir = { preventDefault: vi.fn() };
    view.emitter.emit("will-redirect", extRedir, "https://evil.test");
    expect(extRedir.preventDefault).toHaveBeenCalledTimes(1);

    await h.manager.closeAll();
  });

  it("html-page-preview: Подавление блокирующих JS-диалогов и beforeunload", async () => {
    const h = createHarness();
    await h.manager.open({ path: "artifacts/r/dialogs.html" });
    const view = h.views[0]!;

    const unloadEv = { preventDefault: vi.fn() };
    view.emitter.emit("will-prevent-unload", unloadEv);
    expect(unloadEv.preventDefault).toHaveBeenCalledTimes(1);

    view.dbgEmitter.emit("message", {}, "Page.javascriptDialogOpening", { type: "alert", message: "hi" });
    await vi.waitFor(() =>
      expect(view.cdpCalls).toContainEqual({ method: "Page.handleJavaScriptDialog", params: { accept: false } }),
    );
    expect(h.manager.getActiveDebugInfo()?.suppressedDialogs).toBe(1);

    await h.manager.closeAll();
  });

  it("html-page-preview: Пересчёт границ при изменении размера окна и появлении баннеров", async () => {
    expect(computeDipBounds({ x: 400, y: 80, width: 600, height: 500 }, 1.25, { width: 1200, height: 800 })).toEqual({
      x: 500,
      y: 100,
      width: 700,
      height: 625,
      visible: true,
    });
    expect(computeDipBounds({ x: 400, y: 80, width: 600, height: 500, slideX: 320 }, 1.25, { width: 1200, height: 800 }))
      .toEqual({ x: 900, y: 100, width: 700, height: 625, visible: true });
    expect(computeDipBounds({ x: 400, y: 80, width: 4, height: 500 }, 1, { width: 1200, height: 800 }).visible).toBe(false);

    const h = createHarness({ zoom: 1 });
    const opened = await h.manager.open({ path: "artifacts/r/deck.html" });
    await vi.waitFor(() => expect(h.events).toContainEqual({ kind: "pagePreview.state", previewId: opened.previewId, state: "ready" }));

    h.manager.setBounds(opened.previewId, { x: 480, y: 64, width: 720, height: 736 });
    expect(h.views[0]!.visible).toBe(true);
    expect(h.views[0]!.bounds).toEqual({ x: 480, y: 64, width: 720, height: 736 });

    // Zoom changes to 1.25 -> DIP bounds recomputed and clamped within window content bounds.
    h.setZoom(1.25);
    expect(h.views[0]!.bounds).toEqual({ x: 600, y: 80, width: 600, height: 720 });

    // Window shrinks -> clamped.
    h.setContentSize(900, 600);
    expect(h.views[0]!.bounds).toEqual({ x: 600, y: 80, width: 300, height: 520 });

    // Banner appears (y shifts down, height shrinks).
    h.setZoom(1);
    h.manager.setBounds(opened.previewId, { x: 360, y: 112, width: 540, height: 488 });
    expect(h.views[0]!.bounds).toEqual({ x: 360, y: 112, width: 540, height: 488 });

    await h.manager.closeAll();
  });

  it("html-page-preview: Зависание HTML-страницы в бесконечном цикле", async () => {
    const h = createHarness({ hangTimeoutMs: 50, heartbeatIntervalMs: 15 });
    const opened = await h.manager.open({ path: "artifacts/r/hang.html" });
    await vi.waitFor(() => expect(h.events).toContainEqual({ kind: "pagePreview.state", previewId: opened.previewId, state: "ready" }));

    h.manager.setBounds(opened.previewId, { x: 400, y: 60, width: 700, height: 600 });
    h.views[0]!.stallTicks = true;

    await vi.waitFor(() =>
      expect(h.events).toContainEqual({ kind: "pagePreview.state", previewId: opened.previewId, state: "hung", reason: "unresponsive" }),
    );
    expect(h.views[0]!.crashed).toBe(1);
    expect(h.views[0]!.visible).toBe(false);
    await h.manager.closeAll();
  });

  it("html-page-preview: Восстановление после падения процесса предпросмотра", async () => {
    const h = createHarness();
    const opened = await h.manager.open({ path: "artifacts/r/deck.html" });
    await vi.waitFor(() => expect(h.events).toContainEqual({ kind: "pagePreview.state", previewId: opened.previewId, state: "ready" }));

    h.views[0]!.emitter.emit("render-process-gone", {}, { reason: "crashed" });
    expect(h.events).toContainEqual({ kind: "pagePreview.state", previewId: opened.previewId, state: "crashed", reason: "crashed" });
    expect(h.views[0]!.visible).toBe(false);

    // Reload creates a fresh session + view from cached bytes without re-downloading.
    const ok = await h.manager.reload(opened.previewId);
    expect(ok).toBe(true);
    expect(h.downloadHtml).toHaveBeenCalledTimes(1);
    expect(h.sessions).toHaveLength(2);
    expect(h.sessions[0]!.clearedStorage).toBe(true);
    expect(h.sessions[1]!.partition).not.toBe(h.sessions[0]!.partition);
    await vi.waitFor(() => expect(h.events.filter((e) => e.kind === "pagePreview.state" && e.state === "ready")).toHaveLength(2));

    await h.manager.closeAll();
  });

  it("html-page-preview: Освобождение предпросмотра при смене треда, экрана, отзыве доступа или выходе", async () => {
    const h = createHarness();
    const opened = await h.manager.open({ path: "artifacts/r/deck.html", spaceId: "spc_1" });
    expect(h.childViews).toHaveLength(1);
    expect(h.manager.getCachedBytes("artifacts/r/deck.html", "spc_1")).toBeDefined();

    // Unrelated space revocation does not close preview.
    await h.manager.closeForSpace("spc_other");
    expect(h.childViews).toHaveLength(1);

    // Matching space revocation disposes view, clears storage, and zeroes bytes.
    const bytesRef = h.manager.getCachedBytes("artifacts/r/deck.html", "spc_1")!;
    await h.manager.closeForSpace("spc_1");
    expect(h.childViews).toHaveLength(0);
    expect(h.sessions[0]!.clearedStorage).toBe(true);
    expect(h.sessions[0]!.protocolUnhandled).toBe(true);
    expect(h.views[0]!.closed).toBe(1);
    expect(bytesRef.every((b) => b === 0)).toBe(true);
    expect(await h.manager.close(opened.previewId)).toBe(false);
  });

  it("html-page-preview: Отклонение обращений IPC из содержимого HTML-предпросмотра", async () => {
    const h = createHarness();
    const opened = await h.manager.open({ path: "artifacts/r/deck.html" });
    const previewWcId = h.views[0]!.id;

    // Untrusted sender webContents ID is ignored.
    expect(h.manager.handleUnconsumedEscape(previewWcId + 999)).toBe(false);
    expect(h.events.some((e) => e.kind === "pagePreview.escape")).toBe(false);

    // Trusted active preview webContents ID emits pagePreview.escape.
    expect(h.manager.handleUnconsumedEscape(previewWcId)).toBe(true);
    expect(h.events).toContainEqual({ kind: "pagePreview.escape", previewId: opened.previewId });

    await h.manager.closeAll();
  });

  it("workspace-search-ui: Перехват Cmd или Ctrl и K при фокусе внутри HTML-предпросмотра", async () => {
    const h = createHarness();
    const opened = await h.manager.open({ path: "artifacts/r/deck.html" });
    await vi.waitFor(() => expect(h.events).toContainEqual({ kind: "pagePreview.state", previewId: opened.previewId, state: "ready" }));

    const wcEmitter = h.views[0]!.emitter;

    // Ctrl+K (Windows/Linux)
    const evCtrl = { preventDefault: vi.fn() };
    wcEmitter.emit("before-input-event", evCtrl, { type: "keyDown", key: "k", code: "KeyK", control: true, meta: false, alt: false, shift: false });
    expect(evCtrl.preventDefault).toHaveBeenCalledTimes(1);
    expect(h.getMainFocusCount()).toBe(1);
    expect(h.events.filter((e) => e.kind === "shortcut.search")).toHaveLength(1);

    // Cmd+K (macOS)
    const evMeta = { preventDefault: vi.fn() };
    wcEmitter.emit("before-input-event", evMeta, { type: "keyDown", key: "K", code: "KeyK", control: false, meta: true, alt: false, shift: false });
    expect(evMeta.preventDefault).toHaveBeenCalledTimes(1);
    expect(h.getMainFocusCount()).toBe(2);
    expect(h.events.filter((e) => e.kind === "shortcut.search")).toHaveLength(2);

    // Non-Latin keyboard layout (e.g. Russian "л" on physical KeyK)
    const evCyr = { preventDefault: vi.fn() };
    wcEmitter.emit("before-input-event", evCyr, { type: "keyDown", key: "л", code: "KeyK", control: true, meta: false, alt: false, shift: false });
    expect(evCyr.preventDefault).toHaveBeenCalledTimes(1);
    expect(h.getMainFocusCount()).toBe(3);
    expect(h.events.filter((e) => e.kind === "shortcut.search")).toHaveLength(3);

    // Non-matching events must pass through untouched
    for (const ignored of [
      { type: "keyUp", key: "k", code: "KeyK", control: true, meta: false, alt: false, shift: false },
      { type: "keyDown", key: "k", code: "KeyK", control: true, meta: false, alt: true, shift: false },
      { type: "keyDown", key: "k", code: "KeyK", control: true, meta: false, alt: false, shift: true },
      { type: "keyDown", key: "k", code: "KeyK", control: false, meta: false, alt: false, shift: false },
      { type: "keyDown", key: "p", code: "KeyP", control: true, meta: false, alt: false, shift: false },
    ]) {
      const ev = { preventDefault: vi.fn() };
      wcEmitter.emit("before-input-event", ev, ignored);
      expect(ev.preventDefault).not.toHaveBeenCalled();
    }
    expect(h.events.filter((e) => e.kind === "shortcut.search")).toHaveLength(3);

    // page-preview-preload.ts remains zero-capability (no contextBridge, no search IPC)
    const preloadSrc = readFileSync(new URL("../preload/page-preview-preload.ts", import.meta.url), "utf8");
    const preloadCode = preloadSrc.replace(/\/\/.*$/gm, "");
    expect(preloadCode).not.toContain("contextBridge");
    expect(preloadCode).not.toContain("ipcRenderer.invoke");
    expect(preloadCode).not.toContain("shortcut.search");
    expect(preloadCode).not.toContain("search.query");

    await h.manager.closeAll();
  });
});
