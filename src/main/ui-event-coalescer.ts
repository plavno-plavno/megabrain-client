import { PERSONAL_STREAM_KEY } from "../shared/spaces.js";
import type { UiEvent } from "../shared/ui.js";

/** Default coalescing window (ms) for consecutive `assistant.delta` UI events (within 16–32 ms spec range). */
export const DEFAULT_DELTA_COALESCE_MS = 24;

type DialogUiEvent = Extract<UiEvent, { kind: "dialog" }>;
type AssistantDeltaEvent = Extract<DialogUiEvent["event"], { type: "assistant.delta" }>;
type AssistantDeltaUiEvent = Omit<DialogUiEvent, "event"> & { readonly event: AssistantDeltaEvent };

function isAssistantDeltaUiEvent(e: UiEvent): e is AssistantDeltaUiEvent {
  return e.kind === "dialog" && e.event.type === "assistant.delta";
}

function deltaBucketKey(e: AssistantDeltaUiEvent): string {
  const streamKey = e.streamKey ?? PERSONAL_STREAM_KEY;
  const runId = (e.event as { runId?: string }).runId ?? "";
  return `${streamKey}\0${e.event.responseId}\0${runId}`;
}

/**
 * Coalesces rapid consecutive `assistant.delta` UI events for the same `(streamKey, responseId, runId)`
 * into a single IPC frame per `windowMs` (default 24 ms). Any non-delta event (such as `assistant.message`,
 * `tool.started`, `dialog.reset`, or `status`) or a delta for another stream/run flushes the buffered delta
 * immediately before forwarding, preserving strict event ordering.
 */
export class UiEventCoalescer {
  private pending: AssistantDeltaUiEvent | null = null;
  private pendingKey: string | null = null;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly sink: (e: UiEvent) => void,
    private readonly windowMs: number = DEFAULT_DELTA_COALESCE_MS,
  ) {}

  emit(e: UiEvent): void {
    if (!isAssistantDeltaUiEvent(e)) {
      this.flush();
      this.sink(e);
      return;
    }

    const key = deltaBucketKey(e);
    if (this.pending && this.pendingKey === key) {
      this.pending = {
        ...e,
        event: {
          ...e.event,
          text: this.pending.event.text + e.event.text,
        },
      };
      return;
    }

    if (this.pending) {
      this.flush();
    }

    this.pending = e;
    this.pendingKey = key;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.flush();
    }, this.windowMs);
    this.timer.unref?.();
  }

  flush(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const buffered = this.pending;
    this.pending = null;
    this.pendingKey = null;
    if (buffered) {
      this.sink(buffered);
    }
  }

  dispose(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.pending = null;
    this.pendingKey = null;
  }
}
