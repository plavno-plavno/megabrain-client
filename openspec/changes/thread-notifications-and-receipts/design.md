# Design

1. **Совместимость со схемой `@megabrain/contracts@0.1.0`:**
   - В `megabrain-client` зафиксирован tarball `contracts@0.1.0`. Новые поля и кадры протокола (`seq`, `ts`, `lastReadSeq`, `otherReadWatermark`, `spaces.unread.*`, `thread.activity`, `thread.read_watermark`, `thread.readers*`, `thread.notify_mode*`) валидируются и прокидываются в `src/shared/spaces.ts`, `src/shared/space-files.ts` (`withExtensions`) и `src/main/spaces.ts` (`onRaw`).
2. **Единая синхронизация IPC и документации:**
   - Новые каналы регистрируются в `src/shared/ipc.ts`, экспонируются в `src/preload/preload.ts`, типизируются в `renderer/lib/api.ts`, обслуживаются в `src/main/main.ts` через `validateInvoke` и документируются в `docs/architecture.md`.
3. **Точное разделение состояний отправки и прочтения:**
   - В `ClientCore.trySend` отправка в Space (`spaceId && threadId`) не переводит сообщение в `"sent"` при записи в сокет — она ждёт прихода `thread.message` от сервера.
   - `SessionView.userId` передаётся в renderer, чтобы локально вычислять `otherReadWatermark(self)` и проверять `@упоминания` себя.
4. **Детектор прочтения и анти-спам:**
   - `SpaceThreadView` отслеживает видимость (`document.visibilityState === "visible"` && `document.hasFocus()` && `distanceFromBottom <= 64`) с таймером `400 ms` (и сбросом при переключении/уходе фокуса) и `lastSentSeqRef`.
   - `ClientCore` дедуплицирует OS-уведомления по `threadId` в окне коалесценции и маршрутизирует клик через `{ kind: "navigate", spaceId, threadId }`.
