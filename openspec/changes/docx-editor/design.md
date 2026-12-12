# Design

## Context

Мотивация и границы изменения описаны в [proposal.md](proposal.md); наблюдаемые требования зафиксированы в спецификации [docx-editor-ui](specs/docx-editor-ui/spec.md).

Текущее состояние `megabrain-client` и архитектурные ограничения, формирующие решение:

- **Сплит-панель предпросмотра (`renderer/components/markdown-preview.tsx`, `AGENTS.md`):** `FilePreviewPane` рендерит правую встроенную сплит-панель шириной `w-[60%]` (`flex` горизонтальный сплит, `rtl:flex-row-reverse`) поверх диалога (`renderer/components/app.tsx`), треда пространства (`renderer/components/space-thread.tsx`) и файлов (`renderer/components/space-files.tsx`). Сейчас `FilePreviewPane` разветвляется на `PageBuildPane`, `HtmlFilePreviewPane` (`isHtmlPath`) и `FileContentPane` (Markdown/код/изображения/извлечённый текст). При этом в `app.tsx` (`openAttachment`), `space-thread.tsx` (`openAttachment`) и `space-files.tsx` (клик по файлу в `inbox/` и `docs/`) файлы `.docx` сейчас либо открываются внешним приложением (`actions.open`), либо (в `artifacts/`) показываются как неформатированный текст только для чтения через `space.readPreview`.
- **Строгая CSP (`src/main/csp.ts`):** `default-src 'none'`, `script-src 'self' <hashes>`, `style-src 'self'`, `img-src 'self' data:`, `frame-src 'none'`, `object-src 'none'`, `worker-src 'none'`. Инъекция тегов `<style>` и встроенных атрибутов `style="..."` блокируется политикой `style-src 'self'`; файл `src/main/csp.ts` модифицировать запрещено.
- **Протокол файлов и IPC (`src/shared/space-files.ts`, `src/main/space-files.ts`, `src/main/space-actions.ts`, `src/shared/ipc.ts`, `src/preload/preload.ts`):**
  - `SpaceFiles.write` сейчас отправляет `files.write` с текстовым `content` без `encoding` и без `expectedSha256`.
  - `SpaceFile` не хранит опциональный `sha256`, а `Artifact` расширяется только полем `page?: ArtifactPageMeta` (восстанавливаемым в `withExtensions`).
  - `src/shared/ipc.test.ts` проверяет отсутствие запрещённых подстрок (`/token|fs\.|file\.read|readFile|gateway|raw|exec/i`) и точное совпадение каналов в `preload.ts` и `MAIN_INVOKE`; `src/shared/architecture-doc.test.ts` сверяет методы `window.megabrain` в `src/preload/preload.ts` с таблицей `### window.megabrain` в `docs/architecture.md`.
- **Согласованный межрепозиторный контракт Path B (`megabrain-core`):** серверная сторона (`@megabrain/docx-kit`, инструменты `doc.read@1` / `doc.edit@1`, метаданные `Artifact.doc` и расширение `files.write` полями `encoding?: "utf8" | "base64"` и `expectedSha256?: string` с HTTP 409 → `conflict`) реализуется параллельно в `megabrain-core` (change `docx-editor`).

## Goals / Non-Goals

**Goals:**
- Реализовать клиентский pure-MIT движок `src/shared/docx-kit/` в 100% схемном паритете с `@megabrain/docx-kit` (`DocBlueprint` v1, 12 типов блоков, `DocRun`, `compileDocx`, `parseDocx` с lossless-частью `megabrain/blueprint.json` и `fidelity: "lossless" | "imported"` + `warnings[]`).
- Обеспечить строгую изоляцию недоверенных байт `.docx`: загрузка (лимит 10 МБ), защита от ZIP-бомб, разбор OOXML и компиляция `.docx` выполняются исключительно в главном процессе; renderer оперирует только Zod-валидированным `DocBlueprint` JSON через 3 `.strict()` IPC-канала.
- Построить полноценный редактор `DocxEditorPane` на 100% MIT-пакетах TipTap Core (`injectCSS: false`, статические CSS-классы в `renderer/app/globals.css`, ноль нарушений `style-src 'self'`), встраиваемый в `FilePreviewPane` (`w-[60%]`, без `role="dialog"`/`fixed inset-0`/попапов).
- Реализовать предсказуемые сценарии сохранения (`docs/` на месте, `artifacts/` по умолчанию копией в `docs/` + опция на месте, импортированный `.docx` с предупреждениями и копией, оптимистичный `conflict` с 3 действиями, встроенная защита от потери несохранённых правок без `window.confirm`).
- Сквозным образом интегрировать `.docx` в личный диалог, треды Space, личные/общие файлы («Новый документ Word»), глобальный поиск `Cmd/Ctrl+K` (подсветка и прокрутка), «Доработать с агентом», экспорт/печать и все 8 локалей + RTL.

**Non-Goals:**
- Реалтайм-совместное редактирование несколькими пользователями (CRDT / Yjs), серверный рендеринг Collabora/WOPI, интерфейс MS Word Tracked Changes / комментариев, редактирование `.xlsx`/`.pptx` и прямое редактирование локальных `.docx` на диске вне Space (отложены на этап 2+, см. [proposal.md](proposal.md)).
- Использование любых коммерческих расширений `@tiptap-pro/*` или ослабление `src/main/csp.ts`.

## Decisions

### 1. Каноническая модель `DocBlueprint` v1 и pure-MIT `src/shared/docx-kit/`

Создаются модули `src/shared/docx.ts` (публичные типы и IPC-схемы) и `src/shared/docx-kit/` (схемы, компилятор, парсер, шаблоны и подсчёт статистики) в точном паритете с `@megabrain/docx-kit` из `megabrain-core`:

- **Структура `DocBlueprint` v1 (Zod, `.strict()`):**
  - `version: z.literal(1)`
  - `title?: string` (max 500), `subtitle?: string` (max 1000)
  - `theme?: z.enum(["corporate", "minimal", "legal"])` (по умолчанию `"corporate"`)
  - `pageSetup`: `{ size: "a4" | "letter", orientation: "portrait" | "landscape", margins: "normal" | "narrow" | "wide" }`
  - `header?: { text?: string (max 500), showPageNumbers?: boolean }`
  - `footer?: { text?: string (max 500), showPageNumbers?: boolean }` — поддерживает токены `{page}` и `{pages}`
  - `blocks: z.array(DocBlock).max(5000)` — ровно 12 канонических типов блоков:
    1. `paragraph`: `{ type: "paragraph", runs: DocRun[], align?: DocAlign }`
    2. `heading`: `{ type: "heading", level: 1 | 2 | 3, runs: DocRun[], align?: DocAlign }`
    3. `bullet_list`: `{ type: "bullet_list", items: DocListItem[] }` (с поддержкой вложенных списков до глубины 4)
    4. `ordered_list`: `{ type: "ordered_list", items: DocListItem[] }`
    5. `task_list`: `{ type: "task_list", items: { checked: boolean, runs: DocRun[] }[] }`
    6. `table`: `{ type: "table", headerRow?: boolean, rows: { cells: { runs: DocRun[], align?: DocAlign, colSpan?: number, rowSpan?: number }[] }[] }`
    7. `callout`: `{ type: "callout", tone: "info" | "warning" | "success" | "note", title?: string, runs: DocRun[] }`
    8. `blockquote`: `{ type: "blockquote", runs: DocRun[] }`
    9. `code_block`: `{ type: "code_block", language?: string, code: string }`
    10. `toc`: `{ type: "toc", title?: string, maxDepth?: 1 | 2 | 3 }`
    11. `page_break`: `{ type: "page_break" }`
    12. `image`: `{ type: "image", dataUrl: SafeRasterDataUri, alt?: string, caption?: string, widthPct?: 25 | 50 | 75 | 100, align?: "left" | "center" | "right" }`
  - `DocRun`: `{ text: string, bold?: boolean, italic?: boolean, underline?: boolean, strike?: boolean, code?: boolean, highlight?: boolean, link?: SafeDocLink }`.
  - **Валидация ссылок и изображений (`src/shared/docx-kit/sanitize.ts`):**
    - `SafeDocLink`: проверяется через `new URL(u)` с белым списком протоколов `http:`, `https:`, `mailto:` (любые `javascript:`, `data:`, `file:`, `vbscript:` отклоняются).
    - `SafeRasterDataUri`: допускается только `^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$` с декодированным размером не выше `2 МБ` на изображение (SVG и прочие MIME запрещены) и дополнительной проверкой магических байт при импорте из `word/media/*` (`detectRasterImageMime`).
- **Компиляция и разбор (`compileDocx` / `parseDocx`):**
  - Зависимости (100% MIT): `docx` (генерация стандартного OOXML с колонтитулами `PageNumber.CURRENT`/`PageNumber.TOTAL_PAGES`, таблицами, стилями `Heading1–3`, выносками, списками, разрывами страниц и встроенными изображениями), уже установленный `jszip` (упаковка/чтение ZIP) и `fast-xml-parser` (безопасный разбор XML с `processEntities: false`, без DTD/XXE).
  - `compileDocx(blueprint)`: генерирует валидный `.docx` (открывается в MS Word, LibreOffice, Google Docs), добавляет в ZIP кастомную часть `megabrain/blueprint.json` (UTF-8 канонический JSON) и обновляет `[Content_Types].xml` / `_rels/.rels` (или неконфликтующий custom part), чтобы MS Word и серверный `megabrain-core` сохраняли полную совместимость. Возвращает `{ bytes: Uint8Array, sha256: string, wordCount: number, estimatedPages: number }`.
  - `parseDocx(bytes)`:
    1. Проверка размера сжатого архива (`<= 10 МБ`, `DOCX_MAX_BYTES = 10 * 1024 * 1024`) и сигнатуры ZIP (`PK\x03\x04`).
    2. **Защита от ZIP-бомб:** проверка числа записей (`<= 500`), запрет путей с `..` / абсолютных путей / управляющих символов, потоковый контроль суммарного распакованного объёма (`<= 50 МБ`, `DOCX_MAX_UNCOMPRESSED_BYTES`) и коэффициента сжатия (`<= 100:1` для записей > 64 КБ). При нарушении — отказ с кодом `invalid_docx` / `too_large`.
    3. Если присутствует `megabrain/blueprint.json`: декодирование UTF-8, `JSON.parse`, строгая валидация по схеме `DocBlueprint` v1 и санитизация ссылок/изображений → возврат `{ blueprint, fidelity: "lossless", warnings: [], wordCount, size }`.
    4. Иначе (`fidelity: "imported"`): структурный разбор `word/document.xml`, `word/numbering.xml`, `word/styles.xml`, `word/header*.xml`, `word/footer*.xml`, `word/_rels/document.xml.rels`, `word/media/*` в 12 типов блоков `DocBlueprint` v1; обнаружение и сбор типизированных `warnings: DocxImportWarning[]` (`unsupported_tracked_changes`, `unsupported_comments`, `unsupported_macros`, `unsupported_smartart`, `unsupported_footnotes`, `unsupported_embedded_object`, `unsupported_link_scheme`, `unsupported_image_format`, `complex_table_simplified`).
- **Метаданные Word-артефактов и расширение `src/shared/space-files.ts`:**
  - `isDocxPath = (path: string): boolean => /\.docx$/i.test(path)` (экспортируется также в `renderer/lib/utils.ts`).
  - `SpaceFile` получает опциональное поле `sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional()`.
  - `ArtifactDocMeta` (`src/shared/docx.ts`): `{ sha256: string, pages?: number, words?: number, status?: ArtifactPageStatus, template?: string, fidelity?: "lossless" | "imported" }`.
  - `Artifact` в `src/shared/space-files.ts` расширяется полем `doc: ArtifactDocMeta.optional()`, а `withExtensions` восстанавливает `doc` из `rawArtifact.doc` аналогично `page`.

**Альтернативы:**
- Прямой разбор `.docx` в renderer через `mammoth` или `docx-preview` — **отвергнуто**: передача недоверенных ZIP/XML байт в renderer расширяет поверхность атаки (XSS/ZIP-бомбы), `mammoth` теряет структуру и не поддерживает обратную компиляцию, а `docx-preview` инжектит `<style>` и inline-стили, несовместимые со строгой CSP `style-src 'self'`.
- Собственный XML-генератор без пакета `docx` — **отвергнуто**: пакет `docx` (MIT) берёт на себя тонкости совместимости OOXML с MS Word (таблицы, отношения медиа, колонтитулы, нумерация списков) и совпадает со стеком `@megabrain/docx-kit` в `megabrain-core`.

### 2. Расширение `files.write`, главный процесс (`SpaceActions`) и 3 узких IPC-канала

- **Расширение `SpaceFiles.write` (`src/main/space-files.ts`):**
  - Сигнатура расширяется опциональным объектом параметров: `write(path: string, content: string, mediaType?: string, spaceId?: string, opts?: { encoding?: "utf8" | "base64"; expectedSha256?: string }): Promise<SpaceFile>`.
  - При задании `encoding` / `expectedSha256` они передаются в WS-кадр `files.write`. При возврате шлюзом ошибки `{ type: "error", code: "conflict", ref }` существующий механизм `SpaceFiles.onError` отклоняет промис с `SpaceFilesError("conflict", message)`, что без изменений преобразуется `fileResult` в `{ ok: false, error: { code: "conflict", message } }`.
- **Обработчики в `SpaceActions` (`src/main/space-actions.ts`):**
  - `readDocx(path, spaceId?)`: проверяет `isDocxPath(path)`, скачивает файл с лимитом `DOCX_MAX_BYTES = 10 * 1024 * 1024`, вычисляет SHA-256 (`createHash("sha256")`), вызывает `parseDocx(bytes)` и возвращает `{ blueprint, sha256, fidelity, warnings, wordCount, size }`.
  - `writeDocx(path, blueprint, expectedSha256?, spaceId?)`: проверяет `isDocxPath(path)` и валидность `DocBlueprint`, компилирует `compileDocx(blueprint)` (проверка размера итогового `.docx` `<= 10 МБ`), кодирует в `base64`, вызывает `files.write(path, base64, DOCX_MIME, spaceId, { encoding: "base64", ...(expectedSha256 ? { expectedSha256 } : {}) })`, возвращает `{ file, sha256: file.sha256 ?? compiled.sha256 }`.
  - `createDocx({ name, title?, template?, spaceId? })`: нормализует `name` в безопасный `docs/<safe-slug>.docx` (транслитерация/очистка опасных символов, без `..`/слэшей, гарантированный суффикс `.docx`, защита от коллизии суффиксом при необходимости), создаёт стартовый `DocBlueprint` по выбранному шаблону (`blank` | `memo` | `report` | `meeting_notes`), компилирует и записывает через `files.write(..., { encoding: "base64" })`, возвращая `{ file, blueprint, sha256 }`.
- **Узкая поверхность IPC (`src/shared/ipc.ts`, `src/preload/preload.ts`, `renderer/lib/api.ts`, `docs/architecture.md`):**

| Метод `window.megabrain` | Канал `MAIN_INVOKE` | Аргументы (`.strict()`) | Ответ `Result<T>` |
|---|---|---|---|
| `readDocx` | `files.readDocx` | `{ path: DocxSpacePath, spaceId?: SpaceId }` | `{ blueprint, sha256, fidelity, warnings, wordCount, size }` |
| `writeDocx` | `files.writeDocx` | `{ path: DocxSpacePath, blueprint: DocBlueprint, expectedSha256?: Sha256Hex, spaceId?: SpaceId }` | `{ file, sha256 }` (или `error.code === "conflict"`) |
| `createDocx` | `files.createDocx` | `{ name: ShortDocName, title?: string, template?: DocTemplateId, spaceId?: SpaceId }` | `{ file, blueprint, sha256 }` |

  - `DocxSpacePath` дополнительно требует `SpacePath` (`^(inbox|docs|artifacts)\/` без `.` и `..`) И окончание `.docx` (без учёта регистра).
  - Имена каналов `files.readDocx`, `files.writeDocx`, `files.createDocx` и методов `readDocx`, `writeDocx`, `createDocx` соответствуют regex-ограничениям `src/shared/ipc.test.ts` (не содержат `token|fs\.|file\.read|readFile|gateway|raw|exec`).
  - В `docs/architecture.md` добавляются все 3 строки в таблицу `### window.megabrain` (проверяется `src/shared/architecture-doc.test.ts`), уточняется роль ограниченного парсера OOXML и добавляется строка в таблицу модели угроз.

**Альтернативы:**
- Использовать существующие `space.readText`/`space.writeText` с сериализацией base64 в renderer — **отвергнуто**: нарушает границу безопасности (сырые байты ZIP/XML попадают в renderer) и смешивает текстовые файлы с бинарными OOXML.

### 3. Архитектура `DocxEditorPane`, TipTap Core (100% MIT) и строгое соблюдение CSP

- **Точка встраивания (`renderer/components/markdown-preview.tsx`):**
  - В `StoredFilePreviewPane` перед веткой `FileContentPane` добавляется проверка `if (isDocxPath(path)) return <DocxEditorPane ... />;`.
  - Контейнер `DocxEditorPane` имеет ту же корневую геометрию сплит-панели, что и `FileContentPane` / `HtmlFilePreviewPane`: `<aside aria-label={fileName(path)} data-testid="file-preview-pane" data-docx-editor="true" className="flex h-full min-h-0 w-[60%] min-w-0 shrink-0 flex-col border-s border-border bg-card">`.
  - **Правило без модалок (`AGENTS.md`):** внутри `DocxEditorPane` не используется `role="dialog"`, `fixed inset-0` или отдельное окно; настройки страницы (`Page Setup`), выбор шаблона при создании и вставка ссылки/изображения реализуются через лёгкие встроенные поповеры/раскрывающиеся полосы внутри самой сплит-панели.
- **Стек TipTap Core (100% MIT) и нулевой inline CSS:**
  - Пакеты: `@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit`, `@tiptap/extension-table`, `@tiptap/extension-table-row`, `@tiptap/extension-table-cell`, `@tiptap/extension-table-header`, `@tiptap/extension-underline`, `@tiptap/extension-text-align`, `@tiptap/extension-highlight`, `@tiptap/extension-image`, `@tiptap/extension-link`, `@tiptap/extension-task-list`, `@tiptap/extension-task-item`, `@tiptap/extension-character-count`.
  - `useEditor({ injectCSS: false, editable: canEdit, extensions: [...] })` — полностью отключает инъекцию `<style>` в `<head>`.
  - **Критическая адаптация расширений под `style-src 'self'`:**
    - `TextAlign` расширяется/переопределяется так, чтобы `renderHTML` выставлял CSS-класс `docx-align-left` / `docx-align-center` / `docx-align-right` / `docx-align-justify` вместо `style="text-align: ..."`.
    - `Highlight` настраивается без inline-стилей (`multicolor: false`, `HTMLAttributes: { class: "docx-highlight" }`).
    - `Table` настраивается с `resizable: false` (чтобы ProseMirror не писал `<col style="width: ...">`), а ширина/выравнивание `Image` кодируются дискретными классами (`docx-img-w-25`..`docx-img-w-100`, `docx-img-align-left|center|right`).
    - `Link` настраивается с `openOnClick: false`, `autolink: false`, `validate: (href) => isSafeDocLink(href)` (только `http:`, `https:`, `mailto:`); клик по ссылке с `Cmd/Ctrl+клик` или через тулбар вызывает `api()?.openLink(url)` (для `http`/`https`).
  - **Кастомные MIT-узлы ProseMirror (`renderer/components/docx-blueprint-tiptap.ts`):**
    - `CalloutNode` (`tone`: `info` | `warning` | `success` | `note`, опциональный `title`) — стилизован статическими классами `.docx-callout`, `.docx-callout-info|warning|success|note`.
    - `TocNode` (`title`, `maxDepth`: `1 | 2 | 3`) — отображает живое оглавление по текущим заголовкам `H1–H3` в документе (пересчёт из `editor.state.doc`), клики прокручивают к заголовку.
    - `PageBreakNode` — атомарный блок, визуализируемый полосой разрыва страницы с подписью «Разрыв страницы».
  - **Двунаправленный конвертер `blueprintToTiptap` / `tiptapToBlueprint` (`renderer/components/docx-blueprint-tiptap.ts`):**
    - Детерминированное и обратимое преобразование между 12 блоками `DocBlueprint` v1 и TipTap JSON-документом.
    - Глубокая сверка канонической сериализации для точного определения `dirty` (без ложного срабатывания сразу после загрузки).
- **Бумажный лист, колонтитулы, структура и статистика (`renderer/components/docx-editor.tsx`, `renderer/app/globals.css`):**
  - Контейнер бумажного листа (`.docx-sheet`) применяет классы параметров страницы: `.docx-size-a4 | .docx-size-letter`, `.docx-orient-portrait | .docx-orient-landscape`, `.docx-margins-normal | .docx-margins-narrow | .docx-margins-wide`, `.docx-theme-corporate | .docx-theme-minimal | .docx-theme-legal`.
  - Полосы верхнего и нижнего колонтитулов отображаются сверху и снизу листа (редактируемые поля текста + переключатель `{page}` / `{pages}` для пользователей с `canEdit`, статичный вид для `viewer`).
  - Сворачиваемая боковая панель структуры документа (`Document Outline`, по умолчанию открыта при наличии ≥ 2 заголовков или по клику на кнопку «Структура») строит дерево `H1–H3` в реальном времени и прокручивает лист к выбранному узлу (`scrollIntoView({ block: "center" })`).
  - Нижняя строка статуса выводит счётчики слов, символов (`@tiptap/extension-character-count`) и оценку числа страниц (`Math.max(1, pageBreaks + Math.ceil(words / wordsPerPageByMargins))`), плюс индикатор режима `lossless`/`imported` и статуса сохранения.
  - Вставка изображений в редакторе: кнопка «Изображение» читает локальный файл PNG/JPEG/WebP через `<input type="file" accept="image/png,image/jpeg,image/webp">` с проверкой размера (`<= 2 МБ`) и `isSafeRasterDataUri`, никогда не принимая SVG.

### 4. Состояния сохранения, артефакты, импорт, конфликты и защита несохранённых правок

Для предсказуемого UX и отсутствия потери данных в `DocxEditorPane` вводится явная машина состояний сохранения:

- **Определение стратегии сохранения по пути и `fidelity`:**
  1. **Обычный файл в `docs/*.docx` с `fidelity === "lossless"`:** основная кнопка (и `Cmd/Ctrl+S`) — «Сохранить» (вызов `writeDocx` по текущему `path` с `expectedSha256`).
  2. **Агентный артефакт в `artifacts/.../*.docx`:**
     - Основная кнопка сохранения по умолчанию — **«Сохранить в `docs/`»** (`data-testid="docx-save-to-docs"`): формирует путь `docs/<safe-slug>.docx` (из базового имени артефакта), записывает через `writeDocx` без `expectedSha256`, переключает активный `activePath` редактора на новый файл в `docs/`, обновляет `sha256` и уведомляет родителя (`onSaved` / `onPathChange`).
     - Рядом отображается вторичная кнопка/пункт **«Сохранить на месте»** (`data-testid="docx-save-in-place"`), сохраняющая новую версию по исходному пути `artifacts/.../*.docx` с текущим `expectedSha256`.
  3. **Внешний импортированный файл (`fidelity === "imported"`):**
     - Если `warnings.length > 0` (или `fidelity === "imported"`), под шапкой отображается неблокирующий янтарный баннер (`data-testid="docx-import-warning-banner"`), перечисляющий локализованные предупреждения и предлагающий кнопку **«Сохранить как копию»** (`docs/<name>-edited.docx`), чтобы исходный файл в `inbox/` или `docs/` оставался нетронутым, если пользователь не выбрал явную перезапись.
- **Разрешение конфликта версий (`error.code === "conflict"`):**
  - Локальный `blueprint` пользователя остаётся в состоянии редактора, флаг `dirty` не сбрасывается.
  - Появляется встроенный баннер конфликта (`data-testid="docx-conflict-banner"`) с 3 кнопками:
    - **«Загрузить последнюю»** (`docx-conflict-reload`): заново вызывает `readDocx(activePath, spaceId)`, заменяя черновик актуальной версией сервера и сбрасывая баннер.
    - **«Сохранить как копию»** (`docx-conflict-copy`): сохраняет текущий черновик в `docs/<name>-copy-<timestamp>.docx` и переключает активный путь редактора на копию.
    - **«Перезаписать»** (`docx-conflict-overwrite`): вызывает `writeDocx` без `expectedSha256`, обновляет локальный `sha256` из ответа и закрывает баннер конфликта.
- **Встроенная защита от потери несохранённых изменений:**
  - При `dirty === true` попытка закрытия сплит-панели (кнопка `X` или `Escape` при `!occluded && !e.defaultPrevented`) либо переключения на другой файл перехватывается: устанавливается `pendingAction: { kind: "close" } | { kind: "switch", nextPath: string }`, и под шапкой отображается встроенная полоса (`data-testid="docx-unsaved-guard"`) с 3 кнопками: **«Сохранить»**, **«Отбросить»**, **«Отмена»**. Нативный `window.confirm` никогда не вызывается.
- **Роль `viewer` в совместном пространстве (`canEdit === false`):**
  - В шапке отображается бейдж «Только чтение» (`data-testid="editor-readonly-badge"`).
  - TipTap переводится в `editable: false`, панель форматирования, редактирование колонтитулов, кнопка сохранения, настройки страницы и кнопка «Доработать с агентом» скрыты/отключены; остаются доступными просмотр бумажного листа, структура документа (`H1–H3`), экспорт «Скачать `.docx`» и «Печать / PDF».

### 5. Интеграция с диалогом, тредами, файлами, глобальным поиском, печатью и i18n/RTL

- **Единое открытие `.docx` во всех точках входа:**
  - `renderer/components/space-files.tsx`: условие открытия в сплит-панели расширяется на `isTextPreviewablePath(f.path) || isDocxPath(f.path) || f.path.startsWith("artifacts/")`. В разделе `docs/` при `canWrite` добавляется кнопка **«Новый документ Word»** (`data-testid="space-new-docx"`), открывающая встроенную строку/поповер с полем имени и выбором шаблона (`Пустой` / `Записка` / `Отчёт` / `Протокол встречи`) → вызов `api().createDocx({ name, title, template, spaceId })` → обновление списка и мгновенное открытие `setPreviewTarget({ path: res.value.file.path })`.
  - `renderer/components/app.tsx` (`Dialog`) и `renderer/components/space-thread.tsx` (`SpaceThreadView`): `openAttachment` расширяется до `isTextPreviewablePath(path) || isDocxPath(path) ? setPreviewTarget({ path }) : files.open(path)`. `previewTarget` и `ArtifactCard` поддерживают `doc?: ArtifactDocMeta`.
- **Карточка Word-артефакта (`ArtifactCard` в `renderer/components/space-files.tsx`):**
  - При наличии `doc?: ArtifactDocMeta` отображаются бейдж `Word · N стр. · M слов` (`data-testid="artifact-doc-meta"`) и, при наличии `doc.status`, бейдж статуса визуальной проверки (`data-testid="artifact-doc-status"`, переиспользуя цветовые токены `PAGE_STATUS_LABELS`). Клик по карточке открывает `DocxEditorPane` в правой 60% сплит-панели.
- **Кнопка «Доработать с агентом» (`onReviseWithAgent`):**
  - В `Dialog` (`app.tsx`): передаётся колбэк `onReviseWithAgent={(docPath) => ...}`, который подставляет ссылку на `docPath` в состояние `text` композера слева и вызывает `textareaRef.current?.focus()`, не закрывая `previewTarget`.
  - В `SpaceThreadView` (`space-thread.tsx`): при `!isViewer` передаётся аналогичный колбэк, обновляющий `drafts[streamKey].text` и фокусирующий композер треда слева (для `viewer` колбэк не передаётся и кнопка не рендерится).
  - В `SpaceFilesPage` (`space-files.tsx`): при переданном `onReviseWithAgent` от `App`/`SpaceWorkspace` (для личного пространства или `owner`/`editor` в Space) происходит переход к диалогу / активному треду с одновременным открытием того же `.docx` в правой 60% сплит-панели и предзаполнением композера слева.
- **Подсветка совпадений из глобального поиска (`highlightQuery`):**
  - При переходе из `WorkspaceSearchPalette` (`Cmd/Ctrl+K`) существующий `NavTarget` (`personal-file` / `space-file`) уже передаёт `searchQuery` в `SpaceFilesPage` → `FilePreviewPane` (`highlightQuery`).
  - В `DocxEditorPane` подключается лёгкий MIT-плагин ProseMirror (`DecorationSet`) для `highlightQuery`: по текстовым узлам документа создаются inline-декорации `<span class="docx-search-match" data-search-match="true">` (без изменения самого `DocBlueprint` и без срабатывания `dirty`), а эффект прокручивает первый элемент `[data-search-match="true"]` в центр (`scrollIntoView({ block: "center" })`).
- **Экспорт и печать:**
  - «Скачать `.docx`»: если в документе нет несохранённых правок, вызывается существующий `onSave` (`api().saveSpaceFile(activePath, spaceId)`), скачивающий реальный `.docx` через системный диалог; если есть несохранённые правки, редактор предлагает предварительно сохранить либо явно информирует о сохранении текущей сохранённой версии.
  - «Печать / PDF»: вызывает `window.print()`. В `renderer/app/globals.css` добавляется блок `@media print`, скрывающий сайдбар, левую панель, шапку, тулбар, баннеры и структуру документа, и выводящий `.docx-sheet` на всю ширину печатной страницы с соблюдением `.docx-page-break { break-after: page; }`.
- **Локализация и RTL:**
  - Все UI-строки обёрнуты в `t(...)` и добавляются в `renderer/lib/i18n/keys.json` и во все 8 словарей (`en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`); проверка через `pnpm i18n:keys --check`.
  - Вся вёрстка редактора использует логические классы (`ms-`/`me-`/`ps-`/`pe-`/`border-s`/`text-start`/`rtl:flex-row-reverse`), а текстовые блоки листа — `dir="auto"`.

## Risks / Trade-offs

- **[Нарушение `style-src 'self'` сторонними расширениями TipTap]** → Обязательный `injectCSS: false`, переопределение `TextAlign` и `Highlight` на статические CSS-классы, `resizable: false` в `Table`, дискретные классы ширины для `Image`, а также автоматическая проверка отсутствия CSP-нарушений и `style="..."` в компонентных и e2e-тестах Electron.
- **[Недоверенные или вредоносные `.docx` (ZIP-бомбы, XXE, `javascript:` ссылки, SVG-скрипты)]** → Весь разбор и компиляция выполняются в главном процессе; лимит 10 МБ сжатого файла, контроль числа записей (≤ 500), распакованного объёма (≤ 50 МБ) и коэффициента сжатия (≤ 100:1), `processEntities: false` в XML-парсере, строгий Zod + белый список протоколов (`http:`, `https:`, `mailto:`) и magic-byte проверка растровых изображений (PNG/JPEG/WebP).
- **[Расхождение схемы `DocBlueprint` между `megabrain-client` и `megabrain-core`]** → Жёсткая фиксация контракта `DocBlueprint` v1 (12 блоков, `DocRun`, `megabrain/blueprint.json`, `ArtifactDocMeta`, `files.write` с `encoding`/`expectedSha256`), общие JSON-фикстуры совместимости в модульных и стендовых тестах, а при последующем релизе `@megabrain/contracts` возможен перенос схем в общий пакет без смены IPC.
- **[Потеря сложного форматирования при сохранении внешнего MS Word `.docx`]** → Чёткое разделение `fidelity: "lossless" | "imported"`, типизированные `warnings[]`, янтарный неблокирующий баннер и рекомендуемое сохранение в отдельную копию `docs/<name>-edited.docx`, защищающее оригинал.
- **[Гонка одновременного редактирования человеком и агентом (`doc.edit@1`)]** → Передача `expectedSha256` при сохранении на месте, обработка серверного `conflict` без потери локального черновика и встроенный баннер выбора («Загрузить последнюю» / «Сохранить как копию» / «Перезаписать»).
- **[Увеличение размера бандла renderer из-за TipTap Core]** → Ленивая подгрузка (`React.lazy` / dynamic import) компонента `DocxEditorPane` при открытии `.docx`, чтобы не замедлять стартовую загрузку экрана диалога.

## Migration Plan

1. Добавить pure-MIT зависимости (`@tiptap/*`, `docx`, `fast-xml-parser`) в `package.json`, без каких-либо `@tiptap-pro/*`.
2. Реализовать `src/shared/docx.ts`, `src/shared/docx-kit/`, расширение `src/shared/space-files.ts`, `src/shared/ipc.ts`, `src/preload/preload.ts`, `renderer/lib/api.ts`, обновить `docs/architecture.md` и `docs/concept/megabrain2-concept.md`.
3. Реализовать `files.write` (`encoding`, `expectedSha256`) в `src/main/space-files.ts`, методы `readDocx`/`writeDocx`/`createDocx` в `src/main/space-actions.ts` и IPC-обработчики в `src/main/main.ts`.
4. Реализовать конвертер `renderer/components/docx-blueprint-tiptap.ts`, стили `renderer/app/globals.css` и компонент `renderer/components/docx-editor.tsx`, подключить в `FilePreviewPane` (`markdown-preview.tsx`).
5. Интегрировать точки входа (`space-files.tsx`, `app.tsx`, `space-workspace.tsx`, `space-thread.tsx`), обновить 8 словарей локализации и покрыть все сценарии модульными, компонентными, интеграционными и e2e-тестами Electron.
6. **Откат:** поскольку `src/main/csp.ts`, существующие каналы `space.readPreview`/`space.open` и формат хранения файлов на платформе обратно совместимы, при необходимости достаточно вернуть маршрутизацию `.docx` в `FilePreviewPane` на прежний `FileContentPane` без миграции данных.
