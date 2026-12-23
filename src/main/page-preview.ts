import { createHash, randomBytes } from "node:crypto";
import { session as electronSession, WebContentsView, type BrowserWindow, type Session } from "electron";
import {
  isHtmlPath,
  PAGE_PREVIEW_MAX_BYTES,
  type PagePreviewBounds,
  type PagePreviewOpenResult,
  type PagePreviewState,
} from "../shared/page-agent.js";
import type { UiEvent } from "../shared/ui.js";
import { SpaceFilesError } from "./space-files.js";

export const PAGE_PREVIEW_SCHEME = "agent-page";

export const PAGE_PREVIEW_SCHEME_PRIVILEGE = {
  scheme: PAGE_PREVIEW_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
} as const;

export const PAGE_PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const BLOCKED_URLS = ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*", "ftp://*/*", "file://*/*"];
const NEW_DOCUMENT_GUARD_SCRIPT = `(() => {
  let t = 0;
  Object.defineProperty(window, '__sandboxTick', { get: () => t });
  setInterval(() => { t++; }, 50);
  const noopAlert = () => undefined;
  const noopConfirm = () => false;
  const noopPrompt = () => null;
  for (const target of [window, Window.prototype]) {
    try {
      Object.defineProperty(target, 'alert', { value: noopAlert, writable: false, configurable: false });
      Object.defineProperty(target, 'confirm', { value: noopConfirm, writable: false, configurable: false });
      Object.defineProperty(target, 'prompt', { value: noopPrompt, writable: false, configurable: false });
    } catch {}
  }
})();`;
const DEFAULT_LOAD_TIMEOUT_MS = 15_000;
const DEFAULT_HANG_TIMEOUT_MS = 5_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 500;
const MIN_VISIBLE_PX = 10;

export interface ComputedDipBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly visible: boolean;
}

/**
 * Converts renderer CSS-pixel `getBoundingClientRect()` bounds to integer DIP bounds for `WebContentsView.setBounds`.
 * Scales by `webContents.getZoomFactor()` (NOT `devicePixelRatio`) and clamps within `mainWindow.getContentBounds()`.
 */
export function computeDipBounds(
  cssBounds: PagePreviewBounds,
  zoomFactor: number,
  contentBounds: { readonly width: number; readonly height: number },
): ComputedDipBounds {
  const z = Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1;
  const maxW = Math.max(0, Math.floor(contentBounds.width));
  const maxH = Math.max(0, Math.floor(contentBounds.height));
  const x = Math.max(0, Math.min(maxW, Math.round(cssBounds.x * z)));
  const y = Math.max(0, Math.min(maxH, Math.round(cssBounds.y * z)));
  const right = Math.max(x, Math.min(maxW, Math.round((cssBounds.x + cssBounds.width) * z)));
  const bottom = Math.max(y, Math.min(maxH, Math.round((cssBounds.y + cssBounds.height) * z)));
  const width = right - x;
  const height = bottom - y;
  // Clip the resting viewport first. Let the window clip the moving right edge
  // so Chromium never reflows the page at intermediate widths.
  const shiftedX = Math.min(maxW, x + Math.round((cssBounds.slideX ?? 0) * z));
  return { x: shiftedX, y, width, height, visible: shiftedX < maxW && width >= MIN_VISIBLE_PX && height >= MIN_VISIBLE_PX };
}

/** Minimal Electron surface required by `PagePreviewManager` (injectable for unit tests). */
export interface PreviewSessionLike {
  readonly protocol: {
    handle(scheme: string, handler: (req: Request) => Response | Promise<Response>): void;
    unhandle(scheme: string): void;
  };
  readonly webRequest: {
    onBeforeRequest(
      filter: { urls: string[] },
      listener: (details: { url: string }, cb: (response: { cancel?: boolean }) => void) => void,
    ): void;
  };
  setPermissionRequestHandler(handler: ((wc: unknown, permission: string, cb: (allowed: boolean) => void) => void) | null): void;
  setPermissionCheckHandler(handler: (() => boolean) | null): void;
  on(event: "will-download", listener: (e: { preventDefault(): void }) => void): unknown;
  clearStorageData(): Promise<void>;
}

export interface PreviewDebuggerLike {
  attach(protocolVersion?: string): void;
  isAttached(): boolean;
  detach(): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

export interface PreviewWebContentsLike {
  readonly id: number;
  readonly debugger: PreviewDebuggerLike;
  loadURL(url: string): Promise<void>;
  focus(): void;
  close(): void;
  isDestroyed(): boolean;
  forcefullyCrashRenderer(): void;
  setWindowOpenHandler(handler: (details: { url: string }) => { action: "deny" }): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...args: unknown[]) => void): unknown;
}

export interface PreviewViewLike {
  readonly webContents: PreviewWebContentsLike;
  setBounds(bounds: { x: number; y: number; width: number; height: number }): void;
  setVisible(visible: boolean): void;
}

export interface PreviewWindowLike {
  isDestroyed(): boolean;
  getContentBounds(): { x: number; y: number; width: number; height: number };
  readonly contentView: {
    addChildView(view: PreviewViewLike): void;
    removeChildView(view: PreviewViewLike): void;
  };
  readonly webContents: {
    getZoomFactor(): number;
    focus?(): void;
    on(event: "zoom-changed", listener: (...args: unknown[]) => void): unknown;
    removeListener(event: "zoom-changed", listener: (...args: unknown[]) => void): unknown;
  };
  on(event: "resize", listener: () => void): unknown;
  removeListener(event: "resize", listener: () => void): unknown;
}

export interface PagePreviewElectronAdapter {
  fromPartition(partition: string, opts?: { cache: boolean }): PreviewSessionLike;
  createView(options: Electron.WebContentsViewConstructorOptions): PreviewViewLike;
}

const defaultElectronAdapter: PagePreviewElectronAdapter = {
  fromPartition: (partition, opts) => electronSession.fromPartition(partition, opts) as unknown as PreviewSessionLike,
  createView: (options) => new WebContentsView(options) as unknown as PreviewViewLike,
};

export interface PagePreviewManagerDeps {
  readonly getMainWindow: () => PreviewWindowLike | BrowserWindow | undefined;
  readonly downloadHtml: (path: string, spaceId?: string) => Promise<Uint8Array>;
  readonly emit: (e: UiEvent) => void;
  readonly preloadPath: string;
  readonly electron?: PagePreviewElectronAdapter;
  readonly electronVersion?: string;
  readonly hangTimeoutMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly loadTimeoutMs?: number;
}

export interface OpenPagePreviewRequest {
  readonly path: string;
  readonly spaceId?: string;
  readonly expectedSha256?: string;
  readonly reportPath?: string;
}

interface ActiveSlot {
  readonly previewId: string;
  readonly origin: string;
  readonly path: string;
  readonly spaceId?: string;
  readonly sha256: string;
  readonly bytes: Uint8Array;
  generation: number;
  ses: PreviewSessionLike;
  view: PreviewViewLike;
  window: PreviewWindowLike;
  state: PagePreviewState;
  desiredVisible: boolean;
  cssBounds?: PagePreviewBounds;
  lastDipBounds?: ComputedDipBounds;
  currentlyVisible: boolean;
  blockedRequests: number;
  blockedNavigations: number;
  suppressedDialogs: number;
  hung: boolean;
  disposed: boolean;
  heartbeat?: ReturnType<typeof setInterval>;
  cleanupWindowListeners?: () => void;
}

export interface PagePreviewDebugInfo {
  readonly previewId: string;
  readonly origin: string;
  readonly path: string;
  readonly spaceId?: string;
  readonly state: PagePreviewState;
  readonly visible: boolean;
  readonly bounds?: ComputedDipBounds;
  readonly blockedRequests: number;
  readonly blockedNavigations: number;
  readonly suppressedDialogs: number;
  readonly webContents: PreviewWebContentsLike;
}

/**
 * Manages the single active isolated `WebContentsView` for untrusted HTML preview in `mainWindow`
 * (`design.md`, decisions 1 and 2). Never uses `<iframe>` and never loosens `app://ui` CSP.
 */
export class PagePreviewManager {
  private active: ActiveSlot | undefined;
  private locked = false;

  setLocked(locked: boolean) {
    this.locked = locked;
    if (this.active) this.syncVisibilityAndBounds(this.active);
  }
  private openSeq = 0;
  private readonly electron: PagePreviewElectronAdapter;
  private readonly electronVersion: string;
  private readonly hangTimeoutMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly loadTimeoutMs: number;

  constructor(private readonly d: PagePreviewManagerDeps) {
    this.electron = d.electron ?? defaultElectronAdapter;
    this.electronVersion = d.electronVersion ?? process.versions.electron ?? "45.7.0";
    this.hangTimeoutMs = d.hangTimeoutMs ?? DEFAULT_HANG_TIMEOUT_MS;
    this.heartbeatIntervalMs = d.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.loadTimeoutMs = d.loadTimeoutMs ?? DEFAULT_LOAD_TIMEOUT_MS;
  }

  async open(req: OpenPagePreviewRequest): Promise<PagePreviewOpenResult> {
    if (!isHtmlPath(req.path)) {
      throw new SpaceFilesError("unsupported", "only html files can be previewed");
    }
    const seq = ++this.openSeq;
    await this.closeAllInternal(false);
    if (seq !== this.openSeq) {
      throw new SpaceFilesError("cancelled", "preview superseded");
    }

    const bytes = await this.d.downloadHtml(req.path, req.spaceId);
    if (seq !== this.openSeq) {
      bytes.fill(0);
      throw new SpaceFilesError("cancelled", "preview superseded");
    }
    if (bytes.byteLength > PAGE_PREVIEW_MAX_BYTES) {
      bytes.fill(0);
      throw new SpaceFilesError("too_large", "html file exceeds 10 MB limit");
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (req.expectedSha256 && sha256.toLowerCase() !== req.expectedSha256.toLowerCase()) {
      bytes.fill(0);
      throw new SpaceFilesError("integrity_mismatch", "html sha256 does not match artifact metadata");
    }

    const win = this.d.getMainWindow() as PreviewWindowLike | undefined;
    if (!win || win.isDestroyed()) {
      bytes.fill(0);
      throw new SpaceFilesError("unavailable", "main window is not available");
    }

    const previewId = `p-${randomBytes(8).toString("hex")}`;
    const origin = `${PAGE_PREVIEW_SCHEME}://${previewId}`;
    const generation = 1;
    const { ses, view } = this.createIsolatedView(previewId, origin, generation, bytes, () => this.active);

    const slot: ActiveSlot = {
      previewId,
      origin,
      path: req.path,
      ...(req.spaceId ? { spaceId: req.spaceId } : {}),
      sha256,
      bytes,
      generation,
      ses,
      view,
      window: win,
      state: "loading",
      desiredVisible: true,
      currentlyVisible: false,
      blockedRequests: 0,
      blockedNavigations: 0,
      suppressedDialogs: 0,
      hung: false,
      disposed: false,
    };
    this.active = slot;
    this.attachToWindow(slot);
    this.bindWebContentsEvents(slot, view.webContents);

    try {
      await this.initCdp(slot);
    } catch {
      if (this.active === slot) {
        await this.closeAllInternal(true);
      }
      throw new SpaceFilesError("failed", "failed to initialize preview sandbox");
    }

    if (slot.disposed || this.active !== slot || seq !== this.openSeq) {
      if (!slot.disposed) await this.disposeSlot(slot, true);
      throw new SpaceFilesError("cancelled", "preview superseded");
    }

    this.d.emit({ kind: "pagePreview.state", previewId, state: "loading" });
    void this.loadSlotContent(slot, generation);

    return {
      previewId,
      electronVersion: this.electronVersion,
      sha256,
      bytes: bytes.byteLength,
    };
  }

  setBounds(previewId: string, bounds: PagePreviewBounds): boolean {
    const slot = this.active;
    if (!slot || slot.disposed || slot.previewId !== previewId) return false;
    slot.cssBounds = bounds;
    this.syncVisibilityAndBounds(slot);
    return true;
  }

  setVisible(previewId: string, visible: boolean): boolean {
    const slot = this.active;
    if (!slot || slot.disposed || slot.previewId !== previewId) return false;
    slot.desiredVisible = visible;
    this.syncVisibilityAndBounds(slot);
    return true;
  }

  focus(previewId: string): boolean {
    const slot = this.active;
    if (!slot || slot.disposed || slot.previewId !== previewId) return false;
    if (slot.state !== "ready" || !slot.currentlyVisible) return false;
    if (!slot.view.webContents.isDestroyed()) {
      slot.view.webContents.focus();
      return true;
    }
    return false;
  }

  async reload(previewId: string): Promise<boolean> {
    const slot = this.active;
    if (!slot || slot.disposed || slot.previewId !== previewId) return false;
    const win = this.d.getMainWindow() as PreviewWindowLike | undefined;
    if (!win || win.isDestroyed()) return false;

    this.stopHeartbeat(slot);
    await this.teardownViewAndSession(slot);
    if (slot.disposed || this.active !== slot) return false;

    slot.generation += 1;
    const gen = slot.generation;
    slot.hung = false;
    slot.state = "loading";
    slot.currentlyVisible = false;
    slot.window = win;

    const { ses, view } = this.createIsolatedView(slot.previewId, slot.origin, gen, slot.bytes, () => this.active);
    slot.ses = ses;
    slot.view = view;
    this.attachToWindow(slot);
    this.bindWebContentsEvents(slot, view.webContents);

    try {
      await this.initCdp(slot);
    } catch {
      slot.state = "crashed";
      this.d.emit({ kind: "pagePreview.state", previewId: slot.previewId, state: "crashed", reason: "init_failed" });
      return false;
    }

    if (slot.disposed || this.active !== slot || slot.generation !== gen) return false;
    this.d.emit({ kind: "pagePreview.state", previewId: slot.previewId, state: "loading" });
    void this.loadSlotContent(slot, gen);
    return true;
  }

  async close(previewId: string): Promise<boolean> {
    const slot = this.active;
    if (!slot || slot.previewId !== previewId) return false;
    this.openSeq += 1;
    await this.disposeSlot(slot, true);
    if (this.active === slot) this.active = undefined;
    return true;
  }

  async closeForSpace(spaceId: string): Promise<void> {
    if (this.active?.spaceId === spaceId) {
      await this.closeAll();
    }
  }

  async closeAll(): Promise<void> {
    this.openSeq += 1;
    await this.closeAllInternal(true);
  }

  /** Reuses verified HTML bytes already cached in the active preview without re-downloading. */
  getCachedBytes(path: string, spaceId?: string): Uint8Array | undefined {
    const slot = this.active;
    if (!slot || slot.disposed) return undefined;
    if (slot.path !== path || slot.spaceId !== spaceId) return undefined;
    return slot.bytes;
  }

  /** Accepts unconsumed Escape signals strictly from the active preview's `WebContents`. */
  handleUnconsumedEscape(senderWebContentsId: number): boolean {
    const slot = this.active;
    if (!slot || slot.disposed || slot.view.webContents.isDestroyed()) return false;
    if (slot.view.webContents.id !== senderWebContentsId) return false;
    this.d.emit({ kind: "pagePreview.escape", previewId: slot.previewId });
    return true;
  }

  /** Read-only main-process inspection hook for E2E verification. */
  getActiveDebugInfo(): PagePreviewDebugInfo | undefined {
    const slot = this.active;
    if (!slot || slot.disposed) return undefined;
    return {
      previewId: slot.previewId,
      origin: slot.origin,
      path: slot.path,
      ...(slot.spaceId ? { spaceId: slot.spaceId } : {}),
      state: slot.state,
      visible: slot.currentlyVisible,
      ...(slot.lastDipBounds ? { bounds: slot.lastDipBounds } : {}),
      blockedRequests: slot.blockedRequests,
      blockedNavigations: slot.blockedNavigations,
      suppressedDialogs: slot.suppressedDialogs,
      webContents: slot.view.webContents,
    };
  }

  // ---------------------------------------------------------------- internals

  private async closeAllInternal(zeroBytes: boolean): Promise<void> {
    const prev = this.active;
    this.active = undefined;
    if (prev) await this.disposeSlot(prev, zeroBytes);
  }

  private createIsolatedView(
    previewId: string,
    origin: string,
    generation: number,
    bytes: Uint8Array,
    getSlot: () => ActiveSlot | undefined,
  ): { ses: PreviewSessionLike; view: PreviewViewLike } {
    // No "persist:" prefix -> purely ephemeral in-memory partition per preview and per reload.
    const partition = generation === 1 ? `page-preview-${previewId}` : `page-preview-${previewId}-g${generation}`;
    const ses = this.electron.fromPartition(partition, { cache: false });

    ses.protocol.handle(PAGE_PREVIEW_SCHEME, (req) => {
      let url: URL;
      try {
        url = new URL(req.url);
      } catch {
        return new Response("bad request", { status: 400 });
      }
      if (url.host !== previewId) return new Response("forbidden", { status: 403 });
      if (url.pathname !== "/" && url.pathname !== "/index.html") return new Response("not found", { status: 404 });
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "x-content-type-options": "nosniff",
          "cache-control": "no-store",
          "content-security-policy": PAGE_PREVIEW_CSP,
        },
      });
    });

    ses.webRequest.onBeforeRequest({ urls: BLOCKED_URLS }, (_details, cb) => {
      const slot = getSlot();
      if (slot && slot.previewId === previewId) slot.blockedRequests += 1;
      cb({ cancel: true });
    });

    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    ses.on("will-download", (e) => e.preventDefault());

    const view = this.electron.createView({
      webPreferences: {
        session: ses as unknown as Session,
        preload: this.d.preloadPath,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        navigateOnDragDrop: false,
        spellcheck: false,
      },
    });
    view.setVisible(false);

    // Ensure origin stays locked before any navigation.
    const wc = view.webContents;
    wc.setWindowOpenHandler(() => {
      const slot = getSlot();
      if (slot && slot.previewId === previewId) slot.blockedNavigations += 1;
      return { action: "deny" };
    });

    const stayInside = (e: unknown, url: unknown) => {
      const targetUrl = typeof url === "string" ? url : "";
      if (targetUrl === "about:blank" || targetUrl === origin || targetUrl.startsWith(`${origin}/`)) return;
      (e as { preventDefault?: () => void })?.preventDefault?.();
      const slot = getSlot();
      if (slot && slot.previewId === previewId) slot.blockedNavigations += 1;
    };
    wc.on("will-navigate", stayInside);
    wc.on("will-redirect", stayInside);
    wc.on("will-prevent-unload", (e) => {
      (e as { preventDefault?: () => void })?.preventDefault?.();
    });

    return { ses, view };
  }

  private attachToWindow(slot: ActiveSlot): void {
    const win = slot.window;
    if (win.isDestroyed()) return;
    win.contentView.addChildView(slot.view);
    slot.view.setVisible(false);
    const onGeometryChange = () => {
      if (!slot.disposed && this.active === slot) this.syncVisibilityAndBounds(slot);
    };
    win.on("resize", onGeometryChange);
    win.webContents.on("zoom-changed", onGeometryChange);
    slot.cleanupWindowListeners = () => {
      if (!win.isDestroyed()) {
        win.removeListener("resize", onGeometryChange);
        win.webContents.removeListener("zoom-changed", onGeometryChange);
      }
    };
  }

  private bindWebContentsEvents(slot: ActiveSlot, wc: PreviewWebContentsLike): void {
    const gen = slot.generation;
    wc.on("before-input-event", (event, input) => {
      if (slot.disposed || this.active !== slot || slot.generation !== gen) return;
      const inp = input as
        | { type?: unknown; key?: unknown; code?: unknown; control?: unknown; meta?: unknown; alt?: unknown; shift?: unknown }
        | undefined;
      if (!inp || inp.type !== "keyDown") return;
      if (inp.alt || inp.shift) return;
      if (!inp.meta && !inp.control) return;
      const key = typeof inp.key === "string" ? inp.key.toLowerCase() : "";
      const code = typeof inp.code === "string" ? inp.code : "";
      if (key !== "k" && code !== "KeyK") return;
      (event as { preventDefault?: () => void } | undefined)?.preventDefault?.();
      if (!slot.window.isDestroyed()) {
        slot.window.webContents.focus?.();
      }
      this.d.emit({ kind: "shortcut.search" });
    });
    wc.on("render-process-gone", (_e, details) => {
      if (slot.disposed || this.active !== slot || slot.generation !== gen) return;
      this.stopHeartbeat(slot);
      slot.currentlyVisible = false;
      try {
        slot.view.setVisible(false);
      } catch {
        // view already removed
      }
      if (slot.state === "hung") return;
      slot.state = "crashed";
      const reason = (details as { reason?: string } | undefined)?.reason ?? "crashed";
      this.d.emit({ kind: "pagePreview.state", previewId: slot.previewId, state: "crashed", reason });
    });
  }

  private async initCdp(slot: ActiveSlot): Promise<void> {
    const wc = slot.view.webContents;
    await wc.loadURL("about:blank");
    if (slot.disposed || wc.isDestroyed()) return;
    const dbg = wc.debugger;
    dbg.attach("1.3");
    dbg.on("message", (_e, method) => {
      if (slot.disposed || wc.isDestroyed()) return;
      if (method === "Page.javascriptDialogOpening") {
        slot.suppressedDialogs += 1;
        void dbg.sendCommand("Page.handleJavaScriptDialog", { accept: false }).catch(() => undefined);
      }
    });
    await dbg.sendCommand("Runtime.enable");
    await dbg.sendCommand("Page.enable");
    await dbg.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: NEW_DOCUMENT_GUARD_SCRIPT });
  }

  private async loadSlotContent(slot: ActiveSlot, generation: number): Promise<void> {
    const wc = slot.view.webContents;
    this.startHeartbeat(slot, generation);
    try {
      await this.raceAlive(wc, wc.loadURL(`${slot.origin}/index.html`), this.loadTimeoutMs);
    } catch (err) {
      if (slot.disposed || this.active !== slot || slot.generation !== generation) return;
      this.stopHeartbeat(slot);
      slot.currentlyVisible = false;
      try {
        slot.view.setVisible(false);
      } catch {
        // ignore
      }
      if (slot.state === "hung" || slot.state === "crashed") return;
      const msg = err instanceof Error ? err.message : String(err);
      const isTimeout = msg.includes("timed out");
      slot.state = isTimeout ? "hung" : "crashed";
      if (isTimeout && !wc.isDestroyed()) {
        slot.hung = true;
        wc.forcefullyCrashRenderer();
      }
      this.d.emit({ kind: "pagePreview.state", previewId: slot.previewId, state: slot.state, reason: msg });
      return;
    }

    if (slot.disposed || this.active !== slot || slot.generation !== generation) return;
    if (slot.state === "hung" || slot.state === "crashed") return;
    slot.state = "ready";
    this.syncVisibilityAndBounds(slot);
    this.d.emit({ kind: "pagePreview.state", previewId: slot.previewId, state: "ready" });
  }

  private raceAlive<T>(wc: PreviewWebContentsLike, p: Promise<T>, ms: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (err?: Error, value?: T) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!wc.isDestroyed()) wc.removeListener("render-process-gone", onGone);
        if (err) reject(err);
        else resolve(value as T);
      };
      const onGone = (_e: unknown, details: unknown) => {
        const reason = (details as { reason?: string } | undefined)?.reason ?? "crashed";
        finish(new Error(`renderer ${reason} during load`));
      };
      const timer = setTimeout(() => finish(new Error(`load timed out after ${ms} ms`)), ms);
      wc.on("render-process-gone", onGone);
      p.then(
        (v) => finish(undefined, v),
        (e) => finish(e instanceof Error ? e : new Error(String(e))),
      );
    });
  }

  private startHeartbeat(slot: ActiveSlot, generation: number): void {
    this.stopHeartbeat(slot);
    let inFlight = false;
    let lastTick = -1;
    let lastProgress = Date.now();
    const wc = slot.view.webContents;

    const triggerHang = () => {
      if (slot.disposed || this.active !== slot || slot.generation !== generation || slot.hung) return;
      slot.hung = true;
      slot.state = "hung";
      this.stopHeartbeat(slot);
      slot.currentlyVisible = false;
      try {
        slot.view.setVisible(false);
      } catch {
        // ignore
      }
      this.d.emit({ kind: "pagePreview.state", previewId: slot.previewId, state: "hung", reason: "unresponsive" });
      if (!wc.isDestroyed()) wc.forcefullyCrashRenderer();
    };

    slot.heartbeat = setInterval(() => {
      if (inFlight || slot.disposed || this.active !== slot || slot.generation !== generation || wc.isDestroyed()) return;
      if (!wc.debugger.isAttached()) return;
      inFlight = true;
      const noAnswer = setTimeout(triggerHang, this.hangTimeoutMs);
      void wc.debugger
        .sendCommand("Runtime.evaluate", {
          expression: 'typeof window.__sandboxTick === "number" ? window.__sandboxTick : -1',
          returnByValue: true,
        })
        .then((res) => {
          if (slot.disposed || this.active !== slot || slot.generation !== generation) return;
          const val = (res as { result?: { value?: unknown } } | undefined)?.result?.value;
          const tick = typeof val === "number" ? val : -1;
          if (tick !== lastTick || tick === -1) {
            lastTick = tick;
            lastProgress = Date.now();
          } else if (Date.now() - lastProgress > this.hangTimeoutMs) {
            triggerHang();
          }
        })
        .catch(() => undefined)
        .finally(() => {
          clearTimeout(noAnswer);
          inFlight = false;
        });
    }, this.heartbeatIntervalMs);
  }

  private stopHeartbeat(slot: ActiveSlot): void {
    if (slot.heartbeat !== undefined) {
      clearInterval(slot.heartbeat);
      slot.heartbeat = undefined;
    }
  }

  private syncVisibilityAndBounds(slot: ActiveSlot): void {
    if (slot.disposed || slot.window.isDestroyed()) return;
    if (slot.state !== "ready") {
      slot.currentlyVisible = false;
      slot.view.setVisible(false);
      if (slot.state === "hung" || slot.state === "crashed") this.stopHeartbeat(slot);
      return;
    }
    if (this.locked || !slot.desiredVisible || !slot.cssBounds) {
      slot.currentlyVisible = false;
      slot.view.setVisible(false);
      this.stopHeartbeat(slot);
      return;
    }
    const zoom = slot.window.webContents.getZoomFactor();
    const dip = computeDipBounds(slot.cssBounds, zoom, slot.window.getContentBounds());
    slot.lastDipBounds = dip;
    if (!dip.visible) {
      slot.currentlyVisible = false;
      slot.view.setVisible(false);
      this.stopHeartbeat(slot);
      return;
    }
    slot.view.setBounds({ x: dip.x, y: dip.y, width: dip.width, height: dip.height });
    slot.view.setVisible(true);
    slot.currentlyVisible = true;
    if (slot.heartbeat === undefined) this.startHeartbeat(slot, slot.generation);
  }

  private async teardownViewAndSession(slot: ActiveSlot): Promise<void> {
    slot.cleanupWindowListeners?.();
    slot.cleanupWindowListeners = undefined;
    if (!slot.window.isDestroyed()) {
      try {
        slot.window.contentView.removeChildView(slot.view);
      } catch {
        // already removed
      }
    }
    const wc = slot.view.webContents;
    if (!wc.isDestroyed()) {
      try {
        if (wc.debugger.isAttached()) wc.debugger.detach();
      } catch {
        // ignore
      }
      try {
        wc.close();
      } catch {
        // ignore
      }
    }
    try {
      slot.ses.protocol.unhandle(PAGE_PREVIEW_SCHEME);
    } catch {
      // ignore
    }
    await slot.ses.clearStorageData().catch(() => undefined);
  }

  private async disposeSlot(slot: ActiveSlot, zeroBytes: boolean): Promise<void> {
    if (slot.disposed) return;
    slot.disposed = true;
    this.stopHeartbeat(slot);
    await this.teardownViewAndSession(slot);
    if (zeroBytes) slot.bytes.fill(0);
  }
}
