# Proposal: Контекст и цитаты в чате — Этап 1 (`space-context-stage-1`)

## Why

На Этапе 1 системы контекста (`docs/concept/megabrain-context-concept.md`) сервер `megabrain-core` автоматически индексирует документы Space и личных диалогов, подмешивает релевантные фрагменты в работу агента и возвращает в ответах структурированные цитаты `citations[]` со ссылками на конкретные страницы PDF, разделы DOCX, строки кода или сообщения, а также статусы индексации файлов (`indexStatus`). Сейчас `megabrain-client` не отображает цитатные ссылки и список источников под сообщениями, не передаёт `originThreadId` при загрузке файлов из треда, не показывает статус индексации на файлах, склеивает PDF без номеров страниц (`mergePages: true`) и открывает PDF/таблицы вне `FilePreviewPane` (через ОС `files.open()`). Чтобы сотрудник пользовался контекстом «даже не понимая этого» — просто бросал файлы в чат и проверял любой факт одним кликом в правой 60% панели предпросмотра — требуется клиентская часть Этапа 1.

## What Changes

- **Концепция и документация (`docs/concept/megabrain-context-concept.md`, `docs/architecture.md`):**
  - Сохраняется согласованный концепт `docs/concept/megabrain-context-concept.md` (v1.0).
  - Обновляется таблица `### window.megabrain` в `docs/architecture.md` (синхронизация с `src/shared/architecture-doc.test.ts`).
- **Контракты, протокол и IPC (`src/shared/`, `src/main/`, `src/preload/`):**
  - В `src/shared/space-files.ts` (`withExtensions`), `src/shared/dialog.ts` (`DialogItem`, `applyDialogEvent`) и `src/shared/conversations.ts` (`ShownMessage`) пробрасываются опциональные `citations?: CitationRef[]` на сообщениях ассистента, `indexStatus?: "queued" | "indexing" | "ready" | "failed"` на `SpaceFile` и событие `UiEvent { kind: "context.indexing", ... }`.
  - В конвейере загрузки вложений из треда (`SpaceThreadView` → `SpaceFiles.upload` → `files.upload`) передаётся `originThreadId = threadId`, чтобы сервер индексировал файл в контекст Space с приоритетом родного треда.
  - Добавляется узкий IPC-канал `space.readBlocks` (через шлюз к `POST /v1/context/blocks` с fallback на постраничный `executor` `extractPdfPages`, `mergePages: false`, без кэширования контента на диск) для постраничного предпросмотра PDF под строгой CSP (`worker-src 'none'`, `frame-src 'none'`).
- **Цитатные чипы и блок «Источники» (`renderer/lib/markdown.tsx`, `app.tsx`, `space-thread.tsx`, `historical-context.tsx`):**
  - Безопасный парсер `Markdown` / `renderInline` в `renderer/lib/markdown.tsx` распознаёт цитатные маркеры `[1]`, `[2]` (только при наличии соответствующего элемента в `citations[]`, без интерпретации сырого HTML) и рендерит их как интерактивные чипы-кнопки.
  - Под сообщением ассистента (в `Dialog`, `SpaceThreadView` и `HistoricalContextView`) отображается компактный блок **«Источники»** с иконкой файла, названием и локацией (`стр. 4`, `раздел …`, `строки 12–28`). Никаких ML-терминов («вектор», «чанк», «RAG») в UI.
- **Якорное 60%-превью в `FilePreviewPane` (`renderer/components/markdown-preview.tsx`, `code-editor.tsx`, `docx-editor.tsx`, `space-files.tsx`):**
  - Строго по правилу `AGENTS.md`: клик по цитате или PDF-файлу открывает **встроенную правую 60% сплит-панель (`FilePreviewPane`, `w-[60%]`)**, сдвигая чат/контент влево — **без модальных окон, `role="dialog"` или попапов**.
  - `previewTarget` расширяется полем `anchor?: PreviewAnchor` (`{ kind: "pdf", page, quote? }`, `{ kind: "doc", heading?, quote? }`, `{ kind: "code", lineStart, lineEnd?, quote? }`, `{ kind: "message", threadId, messageId, seq }`).
  - Добавляется постраничный просмотрщик PDF внутри `FilePreviewPane` (навигация по страницам `Стр. X / N`, мгновенный переход на `anchor.page` и подсветка цитируемого фрагмента `<mark>`), прыжок к строке в `CodeEditor` (`jumpToLine`) и к заголовку/фрагменту в `DocxEditorPane`.
  - Для цитат на сообщения (`kind: "message"`) клик использует существующий `navTarget` (`useMessageFocus` / `HistoricalContextView`).
- **Статусы индексации и согласование `untrusted_context` (`space-files.tsx`, `approval/page.tsx`):**
  - В строках `SpaceFilesPage`, на `ArtifactCard` и `AttachmentChip` показывается ненавязчивый бейдж статуса индексации (`Индексируется` / `Готово к поиску` / `Не удалось проиндексировать`), обновляемый в реальном времени по `UiEvent { kind: "context.indexing" }`.
  - В окне согласования `/approval` поддерживается причина `untrusted_context` с понятным предупреждением о внешнем действии после чтения документов из контекста пространства.
- **Локализация (`renderer/lib/i18n/`):**
  - Все новые UI-строки добавляются в `keys.json` и во все 8 переводов (`en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`) с поддержкой RTL (`pnpm i18n:keys --check`).

### Что отложено на следующие этапы (Этап 2+)

- **Этап 2:** зум и SVG-оверлей подсветки `bbox` на изображениях и сканах внутри 60%-превью.
- **Этап 3:** панель контекста `<ContextBar>` над композером, вкладка «Контексты» в `SpaceWorkspace`, пункт «Контексты» в личном сайдбаре, сценарий «Поделиться контекстом в другой чат» (`live`/`snapshot`, с `usePagePreviewOcclude`).
- **Этап 4:** табличный просмотрщик XLSX/CSV с вкладками листов и переходом на строку/ячейку внутри `FilePreviewPane`.
- **Этап 5:** адаптивный чип уровня `[Департамент]` в `<ContextBar>` и бейджи `Verified` корпоративного контекста.
- **Отложено (Post-MVP):** `AudioPreviewPane` со стримингом через кастомную main-схему (`Range`-запросы под CSP `media-src 'self'`) и кликабельным транскриптом по таймкодам.

## Capabilities

### New Capabilities
- `space-context-ui`: безопасные цитатные чипы `[1]` и блок «Источники» в ответах агента, якорное открытие документов (постраничный PDF, DOCX, текст/код) и сообщений строго в правой 60% встроенной сплит-панели `FilePreviewPane` под строгой CSP, передача `originThreadId` при загрузке из треда, реактивные бейджи статуса индексации файлов и обработка причины согласования `untrusted_context`.

### Modified Capabilities
<!-- В megabrain-client/openspec/specs/ ещё нет заархивированных спецификаций -->

## Impact

- **Main / Preload / Executor (`megabrain-client/src/`):** `src/shared/ipc.ts`, `src/shared/ui.ts`, `src/shared/dialog.ts`, `src/shared/space-files.ts`, `src/shared/conversations.ts`, `src/main/space-files.ts`, `src/main/space-actions.ts`, `src/main/core.ts`, `src/executor/extract.ts`, `src/preload/preload.ts`.
- **Renderer (`megabrain-client/renderer/`):** `renderer/lib/api.ts`, `renderer/lib/markdown.tsx`, `renderer/components/markdown-preview.tsx`, `renderer/components/code-editor.tsx`, `renderer/components/docx-editor.tsx`, `renderer/components/space-files.tsx`, `renderer/components/space-thread.tsx`, `renderer/components/app.tsx`, `renderer/components/historical-context.tsx`, `renderer/app/approval/page.tsx`, `renderer/lib/i18n/*.json`.
- **Документация:** `docs/architecture.md`, `docs/concept/megabrain-context-concept.md`.
