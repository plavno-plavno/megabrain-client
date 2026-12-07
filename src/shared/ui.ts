/** События main → renderer и состояние для интерфейса. Токена и путей открытых папок за пределами экрана папок здесь нет. */
import type { DialogEvent, DialogState } from "./dialog.js";

export type SessionView = {
  readonly state: "signed_out" | "signing_in" | "signed_in";
  readonly email?: string;
  readonly reason?: { readonly kind: string; readonly message: string };
  /** Хранилище ключей недоступно: вход потребуется после перезапуска. */
  readonly ephemeral: boolean;
};

export interface AppStatus {
  readonly session: SessionView;
  readonly connection: "idle" | "connecting" | "online" | "offline" | "cert_error" | "unauthorized";
  readonly connectionError?: string;
  /** Признаки политики для интерфейса; null — политика не получена (локальных инструментов нет). */
  readonly policy: { readonly allowRoots: boolean } | null;
}

export type UiEvent =
  | { readonly kind: "status"; readonly status: AppStatus }
  | { readonly kind: "dialog"; readonly event: DialogEvent }
  | { readonly kind: "dialog.reset" }
  | { readonly kind: "roots"; readonly roots: readonly RootView[]; readonly filesEnabled: boolean }
  | { readonly kind: "error"; readonly code: string; readonly message: string };

export interface RootView {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly available: boolean;
}

export interface UiSnapshot {
  readonly status: AppStatus;
  readonly dialog: DialogState;
  readonly roots: readonly RootView[];
  readonly filesEnabled: boolean;
}
