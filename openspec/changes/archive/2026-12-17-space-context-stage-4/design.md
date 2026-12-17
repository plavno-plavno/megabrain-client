# Design

## Context

См. [proposal.md](./proposal.md). В `megabrain-client` уже есть:
- правая 60% сплит-панель `FilePreviewPane` (`w-[60%]`, `renderer/components/markdown-preview.tsx`) с `PdfPagesPreviewPane`, `ImagePreviewPane`, `DocxEditorPane`, `HtmlFilePreviewPane` и `CodeEditor`;
- зависимость `exceljs: ^4.4.0` в `package.json`, уже доступная в `main`;
- строгий контракт `MAIN_INVOKE` (`src/shared/ipc.ts`), проверяемый `src/shared/architecture-doc.test.ts`, и проверка 9 словарей `pnpm i18n:keys --check`.

## Goals / Non-Goals

**Goals:**
- Сделать предпросмотр таблиц `.xlsx`, `.csv` и `.tsv` полноценным и удобным внутри правой 60% сплит-панели `FilePreviewPane` (`w-[60%]`, строго по `AGENTS.md`, без модалок).
- Исключить передачу сырых бинарников `.xlsx` в renderer и локальное кэширование контента на диске: разбор выполняется либо на сервере (`context.table` через шлюз), либо в `main` (`exceljs` / RFC-4180 CSV/TSV парсер с лимитами 10 МБ и 500 строк на лист).
- Поддержать кликабельные цитаты `anchor.kind === "table"` (автовыбор листа, подсветка `rowStart..rowEnd` и `col`, скролл к строке) и понятное отображение цитат `anchor.kind === "db"` в `CitationList` и тредах/чатах.
- Сохранить строгую CSP (`style-src 'self'`, 0 inline `style="..."`), 9 языков + RTL и нуль ML-жаргона.

**Non-Goals:**
- Редактирование ячеек/формул Excel в клиенте (табличный просмотрщик read-only, для системного редактирования доступна кнопка «Открыть в системе» / «Сохранить»).
- Админ-UI курации и бейджи `Verified` (Этап 5).
- Аудиоплеер (Post-MVP).

## Decisions

### 1. Общие схемы и IPC `space.readTable` (`src/shared/`, `src/main/`, `src/preload/`, `docs/architecture.md`)
- В `src/shared/context.ts` добавить:
  - `isTabularPath(path: string): boolean => /\.(xlsx|csv|tsv)$/i.test(path);`
  - Zod-схемы `TablePreviewSheet` (`name`, `columns[]`, `rows[]` как `Record<string, string | number | boolean | null>`, `totalRows`, `truncated`), `ContextTableResult` (`type: "context.table.result"`, `requestId`, `path`, `format: "xlsx" | "csv" | "tsv"`, `sheets[]`), `ContextTableResponse`.
- В `src/shared/space-files.ts` включить `ContextTableResult` в `FilesReply`.
- В `src/shared/ipc.ts` добавить `.strict()` канал `"space.readTable"`:
  ```ts
  "space.readTable": z.tuple([
    z.object({
      path: spacePath,
      spaceId: SpaceId.optional(),
      sourceScope: ContextEntityId.optional(),
      versionId: ContextEntityId.optional(),
      threadId: ThreadId.optional(),
      conversationId: ContextEntityId.optional(),
    }).strict(),
  ])
  ```
- В `src/main/space-files.ts`: расширить `onRaw` на `type === "context.table.result"` и добавить `SpaceFiles.readTable(path, spaceId?, opts?)` → отправляет `{ type: "context.table", ... }`.
- В `src/main/space-actions.ts`: `SpaceActions.readTable(path, spaceId?, opts?)`:
  - Сначала пробует серверный `this.d.files.readTable(path, spaceId, opts)` (обязательно для cross-scope / snapshot файлов, чтобы не скачивать файл из чужого Space!).
  - Если `!crossScope` и сервер вернул `unknown_type` / `unavailable` / `not_found`, скачивает файл в память (лимит `10 MiB`, без записи на диск) и парсит в `main` (`ExcelJS.Workbook` для `.xlsx`, RFC-4180 с автоопределением `,`/`;`/`\t` для `.csv`/`.tsv`, до 500 строк на лист, до 50 листов).
- В `src/preload/preload.ts` и `renderer/lib/api.ts`: метод `readSpaceTable(path, spaceId?, opts?)`.
- В `docs/architecture.md`: строка `| \`readSpaceTable\` | \`space.readTable\` | ... |` в `### window.megabrain`.

### 2. Компонент `TablePreviewPane` (`renderer/components/table-preview.tsx`)
- Встраивается в `StoredFilePreviewPane` (`markdown-preview.tsx`) при `isTabularPath(path)` (раньше `FileContentPane`, так что `.csv`/`.tsv`/`.xlsx` открываются сразу в табличной сетке, а не как сырой текст!).
- Шапка: иконка `Table2`, имя файла, бейдж формата (`XLSX`/`CSV`/`TSV`), сводка «{rows} строк · {cols} колонок», кнопки «Сохранить», «Открыть в системе» (скрывается для cross-scope без прямого доступа) и закрытия (`Escape` с учётом `usePagePreviewOccluded()`).
- Панель вкладок листов (`role="tablist"`, `data-testid="table-sheet-tab"`) при `sheets.length > 0`, автоматический выбор `anchor.sheet` при открытии по цитате.
- Строка фильтрации (`data-testid="table-filter-input"`, поиск по всем ячейкам текущего листа с подсветкой `<mark>` через `HighlightedText`).
- Сетка `<table className="w-full border-collapse text-start text-xs">`:
  - Sticky `<thead>` с номером строки `#` и названиями колонок (выделение колонки при `anchor.col`).
  - Строки `<tr>` с `data-testid="table-row"`, `data-row-number={rowNum}` (1-based), `data-row-highlighted={inRange ? "true" : undefined}` (`bg-amber-400/15`), автопрокрутка первой подсвеченной строки (`scrollIntoView`).
  - При `sheet.truncated === true` внизу отображается компактная заметка «Показаны первые {shown} из {total} строк».
  - Нуль inline `style="..."`, RTL логические классы (`ms-*`, `me-*`, `ps-*`, `pe-*`, `text-start`).

### 3. Цитаты `table` и `db` и открытие таблиц из всех экранов
- В `renderer/lib/markdown.tsx`:
  - `formatCitationLocation`:
    - `table`: при наличии `rowStart` и `rowEnd > rowStart` → `t("Лист «{sheet}», стр. {start}–{end}", ...)`; при `rowStart` → `t("Лист «{sheet}», стр. {start}", ...)`; иначе `t("Лист «{sheet}»", ...)`.
    - `db`: `t("БД · {table}", { table: anchor.table })`.
  - `CitationList`: иконка `Table2` для `table`, `Database` для `db`.
- В `SpaceThreadView`, `Dialog` (`app.tsx`), `SpaceFilesPage` и `SpaceContextsPage`:
  - Обновить `openAttachment` / клик по файлу, включив `isTabularPath(path)` → открывать `FilePreviewPane` (`w-[60%]`) вместо системного `files.open()`.
  - Для цитаты с `anchor.kind === "db"`: не пытаться открывать `FilePreviewPane` по несуществующему файлу — показывать компактное inline-уведомление/карточку метаданных подключения и таблицы (без модалки и без ошибки загрузки файла).

## Risks / Trade-offs

- **[Risk] Большие `.xlsx` или ZIP-бомбы при разборе в `main`** → Лимит `10 MiB` на скачивание, ограничение 50 листов и 500 строк на лист, плюс в приоритете серверный разбор через `context.table`.
- **[Risk] Сломанный старый тест, который ожидал `.csv` в `CodeEditor`** → Проверить существующие тесты `markdown-preview.test.tsx` / `space-files.test.tsx`; оставить переключение «Таблица / Текст» для `.csv`/`.tsv` внутри `TablePreviewPane` или проверить ожидания тестов, чтобы ничего не сломать! (Если `.csv` открывается по умолчанию в `TablePreviewPane`, то существующие тесты на `.md`/`.ts`/`.json` не затронуты, а при необходимости кнопка «Исходный текст» позволит посмотреть/редактировать `.csv` как текст.)

## Migration Plan

1. Расширить `src/shared/{context,space-files,ipc}.ts`, `src/main/{space-files,space-actions,main}.ts`, `src/preload/preload.ts`, `renderer/lib/api.ts`, `docs/architecture.md`.
2. Реализовать `renderer/components/table-preview.tsx`, встроить в `markdown-preview.tsx`, обновить `markdown.tsx`, `space-files.tsx`, `space-thread.tsx`, `app.tsx`.
3. Добавить переводы в `keys.json` и 8 словарей (`pnpm i18n:keys --check`).
4. Написать unit/component тесты и Electron Playwright E2E `test/e2e/space-context-stage4.e2e.ts`, прогнать все проверки.
