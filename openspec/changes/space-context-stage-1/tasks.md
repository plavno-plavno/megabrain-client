# Tasks: Контекст и цитаты в чате — Этап 1 (`megabrain-client`)

## 1. Документация, протокол, IPC и постраничный экстрактор

- [x] 1.1 Сохранить согласованный концепт `docs/concept/megabrain-context-concept.md` (v1.0) и обновить `@megabrain/contracts` (если требуется синхронизация типов `CitationRef`, `ContextAnchor`, `IndexStatus`); проверка: файл существует, `pnpm build` проходит без ошибок типов.
- [x] 1.2 Расширить `src/shared/space-files.ts` (`withExtensions`, `indexStatus`), `src/shared/dialog.ts` (`DialogItem.citations`, `applyDialogEvent`), `src/shared/conversations.ts`, `src/shared/ui.ts` (`context.indexing`), `src/shared/ipc.ts` (канал `space.readBlocks` и `originThreadId` в загрузке), `src/main/space-files.ts` / `space-actions.ts` / `core.ts`, `src/preload/preload.ts`, `renderer/lib/api.ts`, `src/executor/extract.ts` (добавить `extractPdfPages` с `mergePages: false`) и обновить таблицу `### window.megabrain` в `docs/architecture.md`; проверка: `pnpm vitest run src/shared/architecture-doc.test.ts src/shared/dialog.test.ts src/executor/extract.test.ts` проходит на 100%.

## 2. Цитаты, статусы индексации и согласование `untrusted_context`

- [x] 2.1 Расширить безопасный парсер `renderer/lib/markdown.tsx` поддержкой `citations` / `onOpenCitation` (маркеры `[1]`, `[2]` → интерактивные чипы только при совпадении с `citations[]`, без сырого HTML) и добавить компонент `CitationList` (блок «Источники» без ML-жаргона); проверка: unit-тесты `markdown-citations.test.tsx` подтверждают рендер чипов, игнорирование `[99]` и экранирование `<script>`.
- [x] 2.2 Подключить `citations` и `CitationList` в `Dialog` (`renderer/components/app.tsx`), `SpaceThreadView` (`renderer/components/space-thread.tsx`) и `HistoricalContextView` (`renderer/components/historical-context.tsx`), связав клик с открытием `FilePreviewPane` по `PreviewAnchor` (и с `navTarget` для `kind = "message"`); проверка: компонентные тесты проверяют передачу `anchor` при клике по цитате.
- [x] 2.3 Прокинуть `originThreadId = threadId` при загрузке файлов из `SpaceThreadView` и добавить реактивные бейджи статуса индексации (`queued`/`indexing`/`ready`/`failed`, обновляются по `UiEvent { kind: "context.indexing" }`) в `SpaceFilesPage`, `ArtifactCard` и `AttachmentChip` (`renderer/components/space-files.tsx`, `app.tsx`); проверка: unit-тесты подтверждают передачу `originThreadId` и реактивную смену бейджа.
- [x] 2.4 Добавить поддержку причины `untrusted_context` в `src/shared/approvals.ts` и окне согласования `renderer/app/approval/page.tsx` (предупреждающий баннер о документах контекста пространства); проверка: компонентный тест окна `/approval` подтверждает рендер предупреждения.

## 3. Якорное 60%-превью (`FilePreviewPane`), CSP и локализация

- [x] 3.1 Расширить `PreviewTarget` в `app.tsx`, `space-thread.tsx`, `space-files.tsx` и `FilePreviewPane` (`renderer/components/markdown-preview.tsx`) полем `anchor?: PreviewAnchor` и переключить клик по `.pdf` в чатах и `SpaceFilesPage` на встроенную правую 60% сплит-панель (`w-[60%]`, без модалок) вместо ОС `files.open()` (сохранив кнопку «Открыть в системе» в заголовке панели); проверка: компонентный тест проверяет `w-[60%]` и отсутствие `[role="dialog"]`.
- [x] 3.2 Реализовать `PdfPagesPreviewPane` внутри `FilePreviewPane` (загрузка постраничных блоков через `space.readBlocks` без записи на диск и без нарушения CSP, навигация `Стр. X / N`, автопереход на `anchor.page`, подсветка `anchor.quote` через `<mark data-search-match="true">` + `scrollIntoView`); проверка: компонентные тесты `pdf-pages-preview.test.tsx` подтверждают переход на стр. 4 и подсветку цитаты.
- [x] 3.3 Добавить якорный переход `jumpToLine` в `CodeEditor` (`renderer/components/code-editor.tsx`) и `anchorHeading`/`anchorQuote` в `DocxEditorPane` (`renderer/components/docx-editor.tsx`); проверка: компонентные тесты подтверждают прокрутку к нужной строке кода и разделу DOCX.
- [x] 3.4 Добавить все новые ключи интерфейса в `renderer/lib/i18n/keys.json` и все 8 переводов (`en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`) с логическими CSS-классами для RTL; проверка: `pnpm i18n:keys --check` завершается с кодом 0.

## 4. Electron E2E и сквозная проверка

- [x] 4.1 Написать Playwright + Electron E2E тест (`test/e2e/space-context.spec.ts`): клик по цитате `[1]` открывает `[data-testid="file-preview-pane"]` с `w-[60%]` и `0` элементов `[role="dialog"]`, отображает стр. 4 PDF без CSP-ошибок, чат слева интерактивен; загрузка из треда передаёт `originThreadId` и обновляет статус `indexing → ready`; `/approval` показывает баннер `untrusted_context`; проверка: `pnpm test:e2e -- space-context` проходит.
- [x] 4.2 Прогнать полный набор проверок `megabrain-client` (`pnpm i18n:keys --check && pnpm lint && pnpm build && pnpm test && pnpm test:e2e -- space-context`); проверка: все команды завершаются с кодом 0.

## Workflow follow-up

- Согласовать и заархивировать change после завершения реализации и прохождения приёмочных проверок.
