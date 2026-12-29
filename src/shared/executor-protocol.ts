/**
 * Messages between main and worker (utilityProcess). The worker has neither a token nor network access to the gateway
 * (design, decision 1). Binary payloads (`Uint8Array`) are passed directly via structured clone without base64.
 */
export type InternalExecutorTool =
  | "internal.extractPdfPages"
  | "internal.extractDocumentText"
  | "internal.parseDocx"
  | "internal.compileDocx"
  | "internal.parseTabular";

export interface RunRequest {
  readonly kind: "run";
  readonly id: string;
  readonly tool: string;
  readonly args: unknown;
  readonly roots: readonly { readonly id: string; readonly path: string }[];
  readonly timeoutMs: number;
  readonly uploadFileTypes?: readonly string[];
}

export type ExecutorRequest = { readonly kind: "ping"; readonly id: string } | RunRequest | { readonly kind: "abort"; readonly id: string };

export type ExecutorError = { readonly code: string; readonly message: string };

export type ExecutorResponse =
  | { readonly kind: "pong"; readonly id: string; readonly pid: number }
  | { readonly kind: "result"; readonly id: string; readonly ok: true; readonly result: unknown; readonly durationMs?: number }
  | { readonly kind: "result"; readonly id: string; readonly ok: false; readonly error: ExecutorError; readonly durationMs?: number };
