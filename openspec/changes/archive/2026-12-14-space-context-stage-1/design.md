# Design: Контекст и цитаты в чате — Этап 1 (`megabrain-client`)

## Context

См. `proposal.md` (Why / What Changes) и `AGENTS.md`. В `megabrain-client` уже реализованы:
- строгий Electron 45.7 + Next.js 16.5 static export (`app://ui`, CSP: `script-src 'self'`, `style-src 'self'`, `worker-src 'none'`, `frame-src 'none'`, `object-src 'none'`, `media-src 'self'`);
- правая 60% сплит-панель `FilePreviewPane` (`w-[60%]` в `renderer/components/markdown-preview.tsx`) для CodeMirror 6, TipTap DOCX, изолированного HTML `WebContentsView` и изображений;
- свой безопасный Markdown-рендерер `renderer/lib/markdown.tsx` (без сырого HTML);
- IPC-контракт `MAIN_INVOKE` (`src/shared/ipc.ts`) с автотестом `src/shared/architecture-doc.test.ts`, проверяющим `docs/architecture.md`;
- 9 языков + RTL (`pnpm i18n:keys --check`).

## Goals / Non-Goals

**Goals:**
- Сделать цитаты и якорный переход в 60% сплит-панель абсолютно естественными (1 клик → нужная страница PDF / строка кода / заголовок DOCX) без ослабления CSP и без модальных окон.
- Решить проблему склеенных PDF (`mergePages: true` в `src/executor/extract.ts`), обеспечив точный постраничный предпросмотр в `FilePreviewPane`.
- Передавать `originThreadId` при загрузке из треда и реактивно показывать `indexStatus` на файлах.

**Non-Goals:**
- Панель `<ContextBar>`, вкладка «Контексты» в Space и модалка «Поделиться контекстом» (Этап 3).
- `bbox`-оверлей на изображениях (Этап 2) и табличный просмотрщик XLSX/CSV (Этап 4).
- Аудио-превью `AudioPreviewPane` (отложено Post-MVP).

## Decisions

### 1. Постраничный предпросмотр PDF без нарушения CSP (`worker-src 'none'`, `frame-src 'none'`)
- **Решение:** добавить IPC-канал `space.readBlocks({ path, spaceId? })` → main запрашивает структурные блоки у шлюза/Space (`POST /v1/context/blocks`, который читает `.derived/{path}.blocks.json`). Если серверные блоки ещё не готовы (например, файл только загружен или индексация не завершена), main делает fallback на обновлённый `executor/extract.ts` с `mergePages: false`, возвращающий `{ pages: { page: number; text: string }[] }` в память (без записи на диск).
- В `FilePreviewPane` добавляется компонент **`PdfPagesPreviewPane`**: шапка с переключателем страниц (`← Стр. 4 / 18 →` + быстрый ввод номера страницы), рендер текста текущей (или прокручиваемой ленты) страницы с подсветкой `anchor.quote` через существующий хелпер `<mark data-search-match="true">` и автоскроллом `scrollIntoView`.
- **Альтернатива:** встраивать PDF.js с Web Worker или `<iframe src="blob:...">`.
- **Почему отвергнута на Этапе 1:** PDF.js требует `worker-src` или нового нативного `WebContentsView` + бандла pdfjs-dist; серверные `.derived/{path}.blocks.json` уже строятся на Этапе 1 для чанкинга, работают за <50 мс, 100% соответствуют строгой CSP и позволяют мгновенно подсвечивать и копировать цитируемый текст. При желании в будущем поверх этого же компонента можно добавить вкладку «Визуальный PDF» через `WebContentsView` по образцу `PagePreviewManager`.

### 2. Безопасный рендер цитат в `renderer/lib/markdown.tsx`
- **Решение:** расширить `Markdown` и `renderInline` опциональными пропсами `citations?: readonly CitationRef[]` и `onOpenCitation?: (citation: CitationRef) => void`.
- Регулярное выражение ищет маркеры `\[(\d+)\]` вне инлайн-кода/ссылок и заменяет на `<button type="button" data-testid="citation-chip">` **только если** номер найден в `citations` (по `c.index`). Несуществующие номера остаются обычным текстом.
- Под блоком `<Markdown>` рендерится компонент **`CitationList`** (компактный сворачиваемый/горизонтальный список чипов «Источники: [1] filename.pdf · стр. 4 …») в `Dialog`, `SpaceThreadView` и `HistoricalContextView`.

### 3. Единый `PreviewAnchor` в `FilePreviewPane`
- **Решение:** расширить тип `PreviewTarget` полем `anchor?: PreviewAnchor` (`pdf | doc | code | message`), а также обновить ветвление в `openAttachment` (`app.tsx`, `space-thread.tsx`) и `SpaceFilesPage` (`space-files.tsx`), чтобы `.pdf` открывались в `FilePreviewPane` (`w-[60%]`), а не в системном приложении ОС (`files.open()`), сохранив при этом кнопку «Открыть в системе» в заголовке панели.
- В `CodeEditor` (`code-editor.tsx`) добавить `jumpToLine?: number` (`view.state.doc.line(clamp(line))` + `EditorView.scrollIntoView(..., { y: "center" })` + подсветка строки).
- В `DocxEditorPane` (`docx-editor.tsx`) добавить `anchorHeading?: string` / `anchorQuote?: string` поверх существующего механизма оглавления и подсветки совпадений.

### 4. Реактивные статусы индексации (`context.indexing`) и `originThreadId`
- **Решение:**
  - В `SpaceThreadView` вызов `attachFiles` / `attachDropped` передаёт `originThreadId: threadId` в `SpaceFiles.upload()` → `files.upload`.
  - В `src/main/core.ts` входящее событие шлюза `context.indexing` ретранслируется в renderer как `UiEvent { kind: "context.indexing", spaceId?, path, status, error? }`, обновляя локальный словарь `indexStatusByKey` в редьюсере `app.tsx` (`spaceId ?? "personal" + ":" + path`), который подмешивается в `SpaceFilesPage`, `ArtifactCard` и `AttachmentChip`.

### 5. Обработка причины `untrusted_context` в `/approval`
- **Решение:** в `src/shared/approvals.ts` (и `renderer/app/approval/page.tsx`) расширить `reason` значением `"untrusted_context"`, отображая заметный предупреждающий баннер (токен `--color-warning`) с текстом на 9 языках о том, что в текущем ходе читались документы пространства.

## Risks / Trade-offs

- **[Risk] Расхождение `MAIN_INVOKE` с `docs/architecture.md` сломает `architecture-doc.test.ts`** → Mitigation: обновление таблицы `### window.megabrain` включено в ту же задачу, что и добавление `space.readBlocks`.
- **[Risk] Поломка `pnpm i18n:keys --check` или RTL-вёрстки** → Mitigation: все строки сразу добавляются во все 9 словарей с логическими классами `ms-/me-/ps-/pe-`.
- **[Risk] Нарушение правила `AGENTS.md` (модалка вместо 60%-панели)** → Mitigation: отдельный Playwright/Vitest ассерт проверяет, что клик по цитате рендерит `[data-testid="file-preview-pane"]` с классом `w-[60%]` и `0` элементов `[role="dialog"]`.
