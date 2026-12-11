# Tasks

## 1. Контракты, состояние диалога и IPC

- [x] 1.1 Обновить `src/shared/spaces.ts`, `src/shared/space-files.ts`, `src/shared/dialog.ts`, `src/shared/ui.ts`, `src/shared/ipc.ts`, `src/preload/preload.ts`, `renderer/lib/api.ts` и `docs/architecture.md` новыми полями (`seq`, `ts`, `lastReadSeq`, `otherReadWatermark`, `userId`) и методами (`spaces.unreadSync`, `threads.markRead`, `threads.readers`, `threads.setNotifyMode`, `ui.setActiveView`). Проверка: `pnpm typecheck && pnpm test src/shared/`.

## 2. Main-процесс: оркестрация `seq`, живые счётчики и OS-уведомления

- [x] 2.1 Доработать `src/main/spaces.ts` и `src/main/core.ts` (подтверждение `"sent"` в Space по серверному `seq`, хранение `unreadBySpace`, обработка `thread.activity` и `thread.read_watermark`, режимы `notifyMode`, коалесценция уведомлений и `onClick` навигация). Проверка: `pnpm test src/main/thread-notifications.test.ts`.
- [x] 2.2 Подключить `onClick`, `app.setBadgeCount`, события `focus`/`blur` и 5 новых IPC-хендлеров в `src/main/main.ts`. Проверка: `pnpm typecheck && pnpm build:app`.

## 3. UI тредов, умный скролл, галочки и поповер «Просмотрено»

- [x] 3.1 Обновить `renderer/components/app.tsx`, `renderer/components/spaces-nav.tsx` и `renderer/components/space-workspace.tsx` (живые счётчики Space/тредов, индикатор `@`, переключатель `notifyMode`, обработка `navigate`). Проверка: `pnpm test renderer/components/spaces-nav.test.tsx renderer/components/space-workspace.test.tsx`.
- [x] 3.2 Обновить `renderer/components/space-thread.tsx` (статусы `⏱ / ✓ / ✓✓`, время сообщения, поповер «Просмотрено», разделитель непрочитанных, кнопки `↓ N` и `@`, 4-условный viewport read-detector с дебаунсом `400 ms`). Проверка: `pnpm test renderer/components/space-thread.test.tsx`.
- [x] 3.3 Добавить тесты `src/main/thread-notifications.test.ts` и `renderer/components/thread-notifications.test.tsx`, покрывающие все сценарии spec, и прогнать полную проверку клиента + `coverage:scenarios` + рестарт стенда. Проверка: `pnpm typecheck && pnpm lint && pnpm test && MB_CHANGE=thread-notifications-and-receipts pnpm coverage:scenarios && pnpm build`.
