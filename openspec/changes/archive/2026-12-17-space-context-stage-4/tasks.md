# Tasks

## 1. Общие схемы, IPC `space.readTable` и мост шлюза

- [x] 1.1 Расширить `src/shared/context.ts` (`isTabularPath`, `TablePreviewSheet`, `ContextTableResult`, `ContextTableResponse`), `src/shared/space-files.ts` (добавить `ContextTableResult` в `FilesReply`) и `src/shared/ipc.ts` (добавить `.strict()` канал `"space.readTable"` с `path`, `spaceId?`, `sourceScope?`, `versionId?`, `threadId?`, `conversationId?`). Проверка: unit-тесты в `src/shared/ipc.test.ts`.
- [x] 1.2 Реализовать `SpaceFiles.readTable` (`context.table` → `context.table.result` в `src/main/space-files.ts`), `SpaceActions.readTable` (приоритет серверного `context.table` + in-memory разбор `exceljs`/CSV/TSV в `main` до 10 МБ / 500 строк на лист без кэша на диск и без fallback на чужой Space при cross-scope в `src/main/space-actions.ts`), зарегистрировать IPC в `src/main/main.ts`, добавить `readSpaceTable` в `src/preload/preload.ts`, `renderer/lib/api.ts` и таблицу `### window.megabrain` в `docs/architecture.md`. Проверка: `pnpm test -- src/shared/architecture-doc.test.ts src/main/space-files.test.ts` и `pnpm test:int`.

## 2. Табличный просмотрщик `TablePreviewPane` и цитаты `table`/`db`

- [x] 2.1 Создать `renderer/components/table-preview.tsx` (`TablePreviewPane` в правой 60% сплит-панели `w-[60%]` без модалок и без inline `style="..."`: вкладки листов с автовыбором `anchor.sheet`, сетка с 1-based нумерацией строк, подсветкой диапазона `rowStart..rowEnd` и колонки `col`, фильтром строк, сводкой строк/колонок, уведомлением об усечении и RTL-классами). Проверка: компонентные тесты `renderer/components/table-preview.test.tsx`.
- [x] 2.2 Встроить `TablePreviewPane` в `renderer/components/markdown-preview.tsx` (`FilePreviewPane`), обновить `formatCitationLocation` и `CitationList` в `renderer/lib/markdown.tsx` (иконки `Table2`/`Database`, формат «Лист «{sheet}», стр. {start}» и «БД · {table}») и обновить открытие `.xlsx`/`.csv`/`.tsv` и цитат `table`/`db` в `space-files.tsx`, `space-thread.tsx`, `space-contexts.tsx` и `app.tsx`. Проверка: компонентные тесты в `renderer/components/table-preview.test.tsx`, `renderer/components/space-context-ui.test.tsx` и `pnpm typecheck`.

## 3. Локализация (9 языков + RTL)

- [x] 3.1 Извлечь все новые ключи в `renderer/lib/i18n/keys.json` и перевести их во всех 8 словарях (`en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`) без ML-жаргона, проверив RTL-классы. Проверка: `pnpm i18n:keys --check` завершается с 0 ошибок.

## 4. E2E-тест Electron и финальная верификация

- [x] 4.1 Написать и прогнать реальный Electron Playwright E2E-тест `test/e2e/space-context-stage4.e2e.ts`: цитата `table` в треде Space открывает `TablePreviewPane` в `w-[60%]` на нужном листе с подсвеченными строками и интерактивным чатом слева, переключение листа, фильтр, клик по `.xlsx` во вкладке «Файлы», цитата `db` без падения, 0 `[role="dialog"]` и 0 нарушений CSP. Проверка: `pnpm build && pnpm exec playwright test space-context-stage4 space-context-stage3 space-context-stage2 space-context`.
- [x] 4.2 Выполнить полную проверку качества `megabrain-client`: `pnpm i18n:keys --check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:int` и `pnpm build`. Проверка: нулевой код выхода всех команд и 100% прохождение тестов.

## Workflow follow-up

- После реализации и верификации этапа 4 во всех трёх репозиториях синхронизировать delta-спеки и заархивировать `space-context-stage-4`.
