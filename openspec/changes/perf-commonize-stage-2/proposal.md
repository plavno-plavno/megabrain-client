# Proposal

## Why

После устранения базовых проблем диска, памяти и холостой нагрузки на этапе 1 в `megabrain-client` остаются четыре ключевых узких места воспринимаемой производительности интерфейса и обработки документов (аудит 1.1, 1.3, 1.4): стартовый JS-бандл весит `1.74 МБ`, так как `CodeMirror 6` и все 9 грамматик Lezer (~791 КБ) загружаются синхронно уже на экране входа; каждый стриминговый токен и нажатие клавиши перерисовывают всё дерево `App` и до 2000 не-виртуализированных сообщений с немемоизированным `Markdown`, параллельно переподписывая IPC-слушатель `WorkspaceSearchPalette`; редактор `DocxEditorPane` на каждое нажатие клавиши запускает полный `tiptapToBlueprint` + Zod `DocBlueprint.parse` + многомегабайтный `JSON.stringify`, а `SpaceFiles.extract` перепарсивает 50 МБ документы до 8 раз подряд в главном процессе без кэша скачиваний и с 13.3 МБ base64 IPC-строками; наконец, `TablePreviewPane` рендерит до 500×500 ячеек без виртуализации, а открытие `[+]` в `ContextBar` / `ShareContextDialog` создаёт всплеск `1 + N` некэшированных запросов `listContexts`. Этап 2 решает эти проблемы с сохранением всех инвариантов `AGENTS.md` (`w-[60%]`, без модалок), строгой CSP `style-src 'self'` (ноль inline `style="..."`), безопасности и 9-язычной i18n/RTL.

## What Changes

- **Ленивая загрузка `CodeEditor` и 9 грамматик Lezer (`renderer/components/code-editor-language.ts`, `renderer/components/code-editor.tsx`, `renderer/components/markdown-preview.tsx`):**
  - Выделить лёгкий модуль `languageLabelForPath` без импорта `@codemirror/*` и `@lezer/*`, чтобы `FilePreviewPane` и стартовый экран не тянули редактор кода в начальный бандл.
  - Загружать `CodeEditor` через `React.lazy` с фолбэком загрузки, а 9 грамматик (`@codemirror/lang-css`, `html`, `javascript`, `json`, `markdown`, `python`, `sql`, `xml`, `yaml`) подгружать динамически (`import()`) по расширению открываемого файла с переконфигурацией `Compartment`, сокращая стартовый JS-бандл на ~750–900 КБ (`> 45%`).
- **Коалесценция IPC-дельт, внешний стор стриминга и мемоизация Markdown (`src/main/main.ts`, `src/main/gateway/connection.ts`, `src/shared/space-files.ts`, `renderer/lib/dialog-store.ts`, `renderer/lib/markdown.tsx`, `renderer/components/app.tsx`, `renderer/components/space-thread.tsx`, `renderer/components/workspace-search.tsx`, `renderer/components/page-preview-occlusion.tsx`):**
  - Коалесцировать последовательные `assistant.delta` в главном процессе в окне `16–32 мс` перед `webContents.send` и пропустить повторный `StreamEvent.safeParse` в `GatewayConnection.process` (уже провалидировано при разборе WS-кадра).
  - Вынести состояние диалогов/стриминга во внешний стор на базе `useSyncExternalStore`, индексированный по `streamKey`, изолировать состояние ввода `<ChatComposer>` от ленты сообщений, обернуть строки сообщений и `Markdown` в `React.memo` с вынесенным на уровень модуля `RegExp` разбора инлайн-разметки.
  - Стабилизировать обработчик подписки IPC в `WorkspaceSearchPalette` через `useRef`, устраняя переподписку на каждом рендере/нажатии клавиши и лишние срабатывания `document.body` `MutationObserver` в `page-preview-occlusion.tsx`.
- **Дебаунс `DocxEditorPane`, однократный парсинг файлов, `ExecutorHost` и LRU-кэш (`renderer/components/docx-editor.tsx`, `src/main/space-files.ts`, `src/main/space-actions.ts`, `src/shared/executor-protocol.ts`, `src/executor/run.ts`, `src/executor/extract.ts`):**
  - В `DocxEditorPane` отслеживать флаг `dirty` по версии документа ProseMirror / базовому состоянию без сериализации `DocBlueprint` на каждое нажатие клавиши, обновлять структуру `H1–H3` и счётчик слов/страниц с дебаунсом напрямую через `editor.state.doc.descendants`, а полную конвертацию `tiptapToBlueprint` + Zod `DocBlueprint.parse` запускать только при сохранении/экспорте.
  - Устранить 8-кратный последовательный перепарсинг PDF/DOCX/XLSX в `SpaceFiles.extract` с помощью однократного извлечения в исполнителе (или кэша по ключу `(path, mtime, size)`).
  - Вынести тяжёлый разбор/компиляцию DOCX (`parseDocx`/`compileDocx`) и таблиц XLSX/CSV (`parseTabularPreview`) из главного потока Electron в изолированный процесс `ExecutorHost` (`utilityProcess`) с передачей `Uint8Array` напрямую через structured clone без base64-кодирования (включая `internal.extractPdfPages`).
  - Добавить ограниченный оперативный LRU-кэш загрузок (`32–64 МБ`, без записи контента на диск, с инвалидацией при записи/выходе) в `SpaceActions`.
- **Виртуализация `TablePreviewPane`, длинных лент чата и TTL-кэш списков контекстов (`renderer/components/table-preview.tsx`, `renderer/components/app.tsx`, `renderer/components/space-thread.tsx`, `renderer/lib/query-cache.ts`, `renderer/components/context-bar.tsx`, `renderer/components/share-context-dialog.tsx`):**
  - Реализовать CSP-безопасную виртуализацию строк `TablePreviewPane` (без inline `style="..."`) с `useDeferredValue` для строки фильтра и однократным разбиением терминов подсветки на запрос вместо повторного разбиения на каждую ячейку.
  - Виртуализировать длинные ленты чата (`> 50` элементов) в личном диалоге и треде Space с сохранением автопрокрутки, перехода к цитатам и 60% сплит-превью.
  - Внедрить `renderer/lib/query-cache.ts` (короткий SWR/TTL-кэш с ограничением параллелизма и инвалидацией по мутациям/выходу), устраняющий всплески `1 + N` некэшированных `listContexts` в `ContextBar` и `ShareContextDialog`.

## Что отложено на следующие этапы

- **Этап 3 (`perf-commonize-stage-3`):** обновление `@megabrain/contracts` до `0.2.0` и подключение `@megabrain/docx-kit` `0.2.0` с удалением ~1756 LOC зеркалируемых схем `src/shared/` и ~2211 LOC форка `src/shared/docx-kit/`; создание единой оболочки `<PreviewPaneShell>`, общих модулей чата `renderer/components/chat/`, унификация `GatewayRpcChannel`, `src/shared/paths.ts`, `renderer/lib/format.ts`, `renderer/lib/ipc-errors.ts` и `renderer/test-utils/mock-megabrain.ts`.
- **Оптимизация серверного бандла и бэкенда:** индексация `StreamHub`, коалесценция в `megabrain-core`, оптимизация `megabrain-cortex` и Admin UI ведутся в соответствующих репозиториях.

## Capabilities

### New Capabilities

- `client-ui-performance`: производительность запуска, стриминга, редактирования документов и отрисовки больших коллекций в `megabrain-client` — ленивая загрузка `CodeEditor` и языковых грамматик, коалесценция IPC-дельт и изоляция стриминга через `useSyncExternalStore` + мемоизированный `Markdown`, дебаунс `DocxEditorPane`, однократный парсинг и вынос DOCX/XLSX/PDF в `ExecutorHost` с прямым `Uint8Array` и оперативным LRU-кэшем, CSP-безопасная виртуализация `TablePreviewPane` и длинных лент чата, а также SWR/TTL-кэш списков контекстов при строгом сохранении 60% сплит-превью (`AGENTS.md`), CSP `style-src 'self'`, безопасности и 9-язычного RTL.

### Modified Capabilities

<!-- Существующие спецификации в `openspec/specs/` не меняют свои контракты на этом этапе; все наблюдаемые требования производительности оформлены в новой capability `client-ui-performance`. -->

## Impact

- **Renderer и бандл:** `renderer/components/code-editor-language.ts` (новый), `renderer/components/code-editor.tsx`, `renderer/components/markdown-preview.tsx`, `renderer/lib/dialog-store.ts` (новый), `renderer/lib/query-cache.ts` (новый), `renderer/lib/markdown.tsx`, `renderer/components/app.tsx`, `renderer/components/space-thread.tsx`, `renderer/components/workspace-search.tsx`, `renderer/components/page-preview-occlusion.tsx`, `renderer/components/docx-editor.tsx`, `renderer/components/table-preview.tsx`, `renderer/components/context-bar.tsx`, `renderer/components/share-context-dialog.tsx`, `renderer/app/globals.css`.
- **Главный процесс и исполнитель:** `src/main/main.ts`, `src/main/core.ts`, `src/main/gateway/connection.ts`, `src/shared/space-files.ts`, `src/main/space-files.ts`, `src/main/space-actions.ts`, `src/shared/executor-protocol.ts`, `src/executor/run.ts`, `src/executor/extract.ts`. `src/main/csp.ts` и `src/preload/page-preview-preload.ts` не изменяются; новые каналы `MAIN_INVOKE` не требуются; `docs/architecture.md` обновляется в таблице процессов (исполнитель дополнительно разбирает/компилирует `.docx` и таблицы).
- **Тесты и проверки:** расширенные модульные, компонентные, интеграционные и Electron Playwright E2E-тесты, проверка размера стартового чанка после `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:int`, `pnpm i18n:keys --check`, `MB_CHANGE=perf-commonize-stage-2 pnpm coverage:scenarios`.
