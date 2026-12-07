/** Сообщения main ↔ исполнитель (utilityProcess). Исполнитель не имеет токена и сети (design, решение 1). */
export type ExecutorRequest =
  | { readonly kind: "ping"; readonly id: string }
  | {
      readonly kind: "run";
      readonly id: string;
      readonly tool: string;
      readonly args: unknown;
      readonly roots: readonly { id: string; path: string }[];
      readonly timeoutMs: number;
    }
  | { readonly kind: "abort"; readonly id: string };

export type ExecutorResponse =
  | { readonly kind: "pong"; readonly id: string; readonly pid: number }
  | { readonly kind: "result"; readonly id: string; readonly ok: true; readonly result: unknown }
  | { readonly kind: "result"; readonly id: string; readonly ok: false; readonly error: { readonly code: string; readonly message: string } };
