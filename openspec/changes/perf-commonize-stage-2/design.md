# Design

## Context

Мотивация и границы этапа описаны в [proposal.md](proposal.md); наблюдаемые требования — в спецификации [client-ui-performance](specs/client-ui-performance/spec.md).

Текущие узкие места `megabrain-client`, выявленные аудитом (1.1, 1.3, 1.4):
- **Стартовый бандл (`1.74 МБ`):** `renderer/components/markdown-preview.tsx` статически импортирует `{ CodeEditor, languageForPath }` из `renderer/components/code-editor.tsx`, который статически тянет `@codemirror/*` и все 9 языковых пакетов `@codemirror/lang-*` (~791 КБ) в главный чанк страницы (включая экран входа).
- **Стриминг и перерисовки:**
  - В `src/main/gateway/connection.ts` `process()` повторно вызывает `StreamEvent.safeParse(m)` после уже выполненного `ServerMessage.parse(raw)` + `withExtensions(...)`; `src/main/main.ts` отправляет каждый `assistant.delta` отдельным `mainWindow.webContents.send(UI_EVENT_CHANNEL, e)`.
  - В `renderer/components/app.tsx` всё состояние `dialogs: Record<string, DialogState>` хранится в `useReducer` корневого `App`: каждый токен `assistant.delta` вызывает перерендер `App`, ленты сообщений (до 2000 не-виртуализированных элементов), немемоизированного `Markdown` (`renderer/lib/markdown.tsx`, где `new RegExp` пересоздаётся при каждом вызове `renderInline`), а также переподписывает `api().onEvent` в `WorkspaceSearchPalette` (`renderer/components/workspace-search.tsx`, зависимости эффекта содержат `query`, `category`, `open`, `executeSearch`) и дёргает `document.body` `MutationObserver` в `page-preview-occlusion.tsx`.
- **Обработка документов и DOCX:**
  - В `renderer/components/docx-editor.tsx` обработчик `onUpdate` вызывает `syncStatsAndDirty`, который на **каждое нажатие клавиши** выполняет `ed.getJSON()` → `tiptapToBlueprint` → Zod `DocBlueprint.parse` → `canonicalBlueprintJson` (`JSON.stringify` с многомегабайтными base64-изображениями).
  - В `src/main/space-files.ts` цикл `extract()` вызывает `fs.read` с увеличивающимся `offset` до 8 раз подряд, причём каждый вызов заново открывает и парсит 50 МБ PDF/DOCX/XLSX в воркере.
  - В `src/main/space-actions.ts` `parseDocx`, `compileDocx` и `parseTabularPreviewInMain` исполняются на главном потоке Electron Main, кэш скачиваний отсутствует, а `SpaceFiles.extractPdfPages` кодирует 10 МБ `Uint8Array` в 13.3 МБ строку base64 перед отправкой в `ExecutorHost`.
- **Большие таблицы, ленты и всплески контекстов:**
  - `renderer/components/table-preview.tsx` рендерит до 500 строк × N колонок одновременно без виртуализации, пересчитывая подсветку поиска на каждую ячейку при каждом нажатии клавиши.
  - `renderer/components/share-context-dialog.tsx` (`attach-here`) и `ContextBar` выполняют `1 + N` некэшированных IPC-вызовов `listContexts` при каждом открытии меню `[+]`.

Неизменные инварианты клиента:
- **AGENTS.md 60% сплит-превью:** любое превью открывается в правой панели `w-[60%]`, без `role="dialog"`, `fixed inset-0` и попапов; левая панель остаётся видимой и интерактивной.
- **Строгая CSP (`src/main/csp.ts`, `style-src 'self'`):** ноль inline-атрибутов `style="..."` и ноль инъекций `<style>` (включая реализацию виртуализации!).
- **Безопасность:** `ExecutorHost` (`utilityProcess`) по-прежнему запускается без сети, токенов и `env` главного процесса; оперативный LRU-кэш никогда не записывает содержимое файлов на диск и очищается при `logout`.
- **9 языков + RTL:** без ML-жаргона, логические CSS-классы (`border-s`/`ms-*`/`ps-*`), `pnpm i18n:keys --check`.

## Goals / Non-Goals

**Goals:**
- Сократить стартовый JS-бандл renderer минимум на 45% (~750–900 КБ) за счёт ленивой загрузки `CodeEditor` и динамического импорта 9 грамматик Lezer.
- Убрать полноэкранные перерисовки при стриминге LLM и наборе текста, снизить частоту IPC-событий дельт до 1 пакета на 16–32 мс и стабилизировать слушатели `WorkspaceSearchPalette`.
- Устранить лаги ввода в `DocxEditorPane`, сократить разбор документов в `SpaceFiles.extract` с 8× до 1×, перенести DOCX/XLSX/PDF-парсинг в `ExecutorHost` с прямым `Uint8Array` и ввести оперативный LRU-кэш загрузок (32–64 МБ).
- Реализовать CSP-безопасную виртуализацию (0 inline `style="..."`) для `TablePreviewPane` и длинных лент чата (`> 50` элементов) и SWR/TTL-кэш `renderer/lib/query-cache.ts`.

**Non-Goals:**
- Замена локальных схем `src/shared/` и `src/shared/docx-kit/` на пакеты `@megabrain/contracts` `0.2.0` и `@megabrain/docx-kit` `0.2.0` (Этап 3).
- Унификация 6 панелей превью в `<PreviewPaneShell>` и объединение чатов в `renderer/components/chat/` (Этап 3).
- Изменение `src/main/csp.ts` или добавление новых IPC-каналов в `MAIN_INVOKE`.

## Decisions

### 1. Разделение `languageLabelForPath` и ленивая загрузка `CodeEditor` + 9 грамматик

- Создать лёгкий модуль `renderer/components/code-editor-language.ts` (0 импортов `@codemirror/*` и `@lezer/*`):
  - Экспортирует `languageLabelForPath(path: string): string` и `languageIdForPath(path: string): CodeLanguageId`.
  - `renderer/components/markdown-preview.tsx` импортирует `languageLabelForPath` синхронно, а сам `CodeEditor` подключает через `React.lazy(() => import("@/components/code-editor").then((m) => ({ default: m.CodeEditor })))` внутри `<Suspense>` (аналогично уже работающему `LazyDocxEditorPane`).
- Внутри `renderer/components/code-editor.tsx`:
  - Заменить 9 статических импортов `@codemirror/lang-*` на таблицу динамических загрузчиков `LOADERS: Record<CodeLanguageId, () => Promise<Extension>>` с `import("@codemirror/lang-...")` и мемоизацией уже загруженных модулей.
  - Подключать расширение языка через `Compartment` (`languageCompartment.of([])` при создании `EditorState`, затем асинхронный `view.dispatch({ effects: languageCompartment.reconfigure(ext) })` с проверкой отмены при смене файла/размонтировании).
  - Сохранить монтирование в `ShadowRoot` с `adoptedStyleSheets` и убрать единственное присваивание `wrap.style.height = "100%"` на статический класс/правило внутри `EDITOR_THEME` (гарантируя 0 inline `style`).

**Альтернативы:**
- Оставить все 9 грамматик внутри одного ленивого чанка `CodeEditor` — **отвергнуто**: хотя это разгрузит стартовый экран, открытие одного `.json`-файла всё равно загружало бы Python/SQL/HTML/XML/CSS/YAML/JS парсеры (~600 КБ лишнего кода); раздельные динамические импорты создают независимые вебпак-чанки на каждую грамматику.

### 2. Коалесценция IPC-дельт, внешний стор `useSyncExternalStore` и мемоизация `Markdown`

- **Главный процесс (`src/main/gateway/connection.ts`, `src/main/main.ts`):**
  - В `GatewayConnection.process`: заменить повторный `StreamEvent.safeParse(m)` на детерминированную проверку дискриминанта `STREAM_EVENT_TYPES.has(m.type)` (т.к. `m` уже провалидирован `ServerMessage.parse(raw)`), а в `withExtensions` пропускать проверки полей, неприменимых к `assistant.delta` (быстрый путь для дельт).
  - В `src/main/main.ts` обернуть `emit(e)` коалесцером `UiEventCoalescer` (окно `24 мс`, в пределах `16–32 мс`): последовательные `{ kind: "dialog", streamKey, event: { type: "assistant.delta", runId, delta } }` для одного `(streamKey, runId)` склеиваются в одно событие `assistant.delta` с объединённой строкой `delta` (и последним `cursor`). Любое не-дельта событие (включая `assistant.message`, `tool.started`, `dialog.reset`, `status`) либо дельта другого `streamKey`/`runId` немедленно сбрасывает накопленный буфер до отправки нового события, сохраняя строгий порядок.
- **Renderer внешний стор (`renderer/lib/dialog-store.ts`):**
  - Создать `DialogStore` с картой `Map<string, DialogState>` и раздельными наборами подписчиков `listenersByKey: Map<string, Set<() => void>>`.
  - Экспортировать хуки `useDialogStream(streamKey: string): DialogState` и `useDialogItems(streamKey: string)` на базе `useSyncExternalStore`, подписывающие компонент **только** на свой `streamKey`.
  - Корневой `App` хранит только глобальное состояние (`status`, `roots`, `filesEnabled`, `unreadBySpace`, `indexStatusByKey`, `spacesVersion`) и передаёт события `dialog`/`dialog.reset`/`snapshot` в `dialogStore` без вызова `setState` на `App` при каждом токене.
  - Выделить `<ChatComposer>` с локальным `useState` текста ввода, чтобы набор символов никогда не вызывал перерисовку ленты сообщений.
- **Мемоизация строк и `Markdown` (`renderer/lib/markdown.tsx`):**
  - Вынести `INLINE_TOKEN_RE` в константу модуля (с использованием локального `matchAll` или сбросом `lastIndex` через создание клона только без перекомпиляции паттерна / итерации без рекурсивной порчи `lastIndex` — в `renderInline` рекурсия для `**bold**` и `*italic*` требует осторожности: безопаснее использовать `const matches = [...text.matchAll(INLINE_TOKEN_RE)]` с модульной константой `INLINE_TOKEN_RE` с флагом `g`, т.к. `String.prototype.matchAll` не мутирует `lastIndex` исходного `RegExp`!).
  - Обернуть `Markdown` и компоненты строк ленты (`MessageRow`, `ToolActivityGroup`, `ArtifactCard`) в `React.memo` со стабильными колбэками (`useCallback`).
- **Стабилизация `WorkspaceSearchPalette` и `PagePreviewOcclusion`:**
  - В `renderer/components/workspace-search.tsx` хранить изменяемые значения (`activeSpaceId`, `category`, `query`, `open`, `executeSearch`, `onClose`, `t`) в `stateRef.current`, оставляя у `useEffect` подписки `api().onEvent` пустой массив зависимостей `[]`.
  - В `renderer/components/page-preview-occlusion.tsx` ограничить перерасчёты `MutationObserver`: ставить микрозадачу/debounce 1 кадра и вызывать `setDomOccluded` только при фактическом изменении булева значения (плюс пропускать мутации текстовых узлов и не-диалоговых поддеревьев, проверяя `addedNodes`/`removedNodes` до `querySelector`).

**Альтернативы:**
- Ввести новый тип IPC-события `dialog.delta_batch` вместо склейки `assistant.delta` — **отвергнуто**: склейка текста последовательных `assistant.delta` одного `(streamKey, runId)` полностью совместима с текущим контрактом `UiEvent` и всеми существующими тестами без изменения `preload.ts` и `src/shared/ui.ts`.

### 3. Дебаунс `DocxEditorPane`, однократный парсинг, `ExecutorHost` с `Uint8Array` и оперативный LRU-кэш

- **Дебаунс в `DocxEditorPane` (`renderer/components/docx-editor.tsx`):**
  - Вместо вызова `ed.getJSON()` → `tiptapToBlueprint` → `DocBlueprint.parse` → `canonicalBlueprintJson` на каждый `onUpdate`:
    - Хранить `savedDocRef = useRef<ProseMirrorNode | null>(null)` и `savedMetaVersionRef` (для настроек страницы, темы и колонтитулов).
    - На `onUpdate`: вычислять `isDirty = !ed.state.doc.eq(savedDocRef.current) || metaDirty` — метод `Node.eq()` ProseMirror проверяет структурное равенство за O(изменённый узел) за счёт структурного шаринга узлов (доли миллисекунды даже на многомегабайтном документе с base64-картинками!).
    - Обновление структуры `H1–H3`, счётчика слов, символов и оценки страниц вынести в дебаунс-таймер `300 мс`, который обходит `ed.state.doc.descendants(...)` напрямую без `getJSON()` и без `tiptapToBlueprint`.
    - Полную конвертацию `tiptapToBlueprint(ed.getJSON(), mergedBase)` + валидацию `DocBlueprint` выполнять только по явному действию сохранения (`Cmd/Ctrl+S`, «Сохранить», «Сохранить в `docs/`», «Сохранить как копию», «Скачать `.docx`»).
- **Однократный парсинг в `SpaceFiles.extract` (`src/main/space-files.ts`, `src/executor/tools.ts`, `src/executor/extract.ts`):**
  - Добавить внутренний инструмент исполнителя `internal.extractDocumentText` (или in-memory кэш последнего разобранного документа в `src/executor/extract.ts` по ключу `(resolvedPath, mtimeMs, size)` с TTL 60 с и максимум 2 записями, с немедленной очисткой), позволяющий вернуть до `MAX_TEXT` символов за **один** вызов `ExecutorHost.request`, вместо 8 последовательных вызовов `fs.read` с повторным разбором PDF/DOCX/XLSX.
- **Вынос DOCX/XLSX/PDF в `ExecutorHost` с прямым `Uint8Array` (`src/shared/executor-protocol.ts`, `src/executor/run.ts`, `src/main/space-files.ts`, `src/main/space-actions.ts`):**
  - Добавить в `src/executor/run.ts` внутренние обработчики:
    - `internal.extractPdfPages`: принимать `{ bytes: Uint8Array }` напрямую (с обратной совместимостью `{ base64?: string }` для старых вызовов, если встретятся в тестах) вместо 13.3 МБ base64-строки.
    - `internal.parseDocx`: принимать `{ bytes: Uint8Array }` → вызывать `parseDocx(bytes)` внутри изолированного воркера (ограниченного `--max-old-space-size=1024`, без сети и токенов).
    - `internal.compileDocx`: принимать `{ blueprint: DocBlueprint }` → возвращать `{ bytes: Uint8Array, sha256, wordCount, sectionsCount, estimatedPages }`.
    - `internal.parseTabular`: принимать `{ path: string, bytes: Uint8Array }` → разбирать `.xlsx`/`.csv`/`.tsv` (ExcelJS) в воркере и возвращать `ContextTableResponse`.
  - В `SpaceActions` (`src/main/space-actions.ts`) использовать эти методы `ExecutorHost` (с сохранением прямого фолбэка в unit-тестах, где `executor` не инжектирован, либо с тестовым in-process адаптером).
  - Обновить таблицу процессов в `docs/architecture.md`: отметить, что разбор/компиляция `.docx` и таблиц `.xlsx`/`.csv`/`.tsv` перенесены в изолированный `utilityProcess` исполнителя.
- **Оперативный LRU-кэш загрузок в `SpaceActions` (`src/main/space-actions.ts`):**
  - Реализовать лёгкий класс `ByteLruCache` в памяти (`maxBytes = 48 * 1024 * 1024` — в целевом диапазоне `32–64 МБ`, `ttlMs = 5 * 60_000`), ключ: `${spaceId ?? "personal"}:${path}:${versionOrSha ?? "latest"}`.
  - Записи размером `> 16 МБ` не кладутся в кэш, чтобы один крупный файл не вытеснял всё остальное.
  - Никакой записи на диск (соблюдается требование «без локального кэширования контента на диске» из `space-context-ui`).
  - Немедленная инвалидация: при `writeText`, `writeDocx`, `createDocx`, `delete`, получении события обновления/удаления файла, и полная очистка `clear()` при `logout` / смене аккаунта.

**Альтернативы:**
- Вынести парсинг DOCX/XLSX в Web Worker в renderer — **отвергнуто**: нарушает строгую CSP `worker-src 'none'` и модель безопасности (сырые байты ZIP/XML никогда не должны попадать в renderer).
- Кэшировать скачанные файлы на диске в `tempDir` — **отвергнуто**: нарушает спецификацию `space-context-ui` («не записывает содержимое файла в постоянный локальный кэш на диске») и требования конфиденциальности.

### 4. CSP-безопасная виртуализация (`TablePreviewPane`, чаты) и SWR/TTL-кэш `query-cache.ts`

- **Как виртуализировать при строгой CSP `style-src 'self'` и 0 inline `style="..."`:**
  - Стандартные библиотеки вроде `@tanstack/react-virtual` полагаются на `style={{ height: `${total}px`, transform: `translateY(${offset}px)` }}`, что **нарушает** строгий запрет `style="..."` под `style-src 'self'`.
  - **Решение — `VirtualSpacer` с двоичным разложением высоты на статические CSS-классы (`renderer/components/virtual-spacer.tsx` + `renderer/app/globals.css`):**
    - В `globals.css` определяются статические утилитарные классы высот-степеней двойки от `1px` до `8192px` (`.vh-1`, `.vh-2`, `.vh-4`, `.vh-8`, `.vh-16`, `.vh-32`, `.vh-64`, `.vh-128`, `.vh-256`, `.vh-512`, `.vh-1024`, `.vh-2048`, `.vh-4096`, `.vh-8192`).
    - Любая целочисленная высота отступа сверху/снизу (`topPadPx`, `bottomPadPx`) раскладывается на сумму степеней двойки (`<= 14` пустых `aria-hidden` элементов `<div>` или `<tr><td colSpan={N} className="p-0"><div className="vh-..." /></td></tr>`), обеспечивая **точную до пикселя** прокрутку и стабильный скроллбар при **0 inline `style="..."`** и **0 инъекций `<style>`**!
- **`TablePreviewPane` (`renderer/components/table-preview.tsx`):**
  - Фиксированная высота строки (`ROW_HEIGHT_PX = 36` через статический класс `h-9`), отслеживание `scrollTop` и `clientHeight` контейнера `gridScrollRef` (через `ResizeObserver` и `onScroll` с `requestAnimationFrame`-троттлингом), рендер окна `[startIdx - overscan, endIdx + overscan]` (`overscan = 10`, итого ~30–50 видимых `<tr>` вместо 500) + `VirtualSpacer` сверху и снизу.
  - Программный скролл к `highlightRowStart` рассчитывает `scrollTop = rowIndex * ROW_HEIGHT_PX - clientHeight / 2`, после чего целевая строка немедленно попадает в окно с `data-row-highlighted="true"`.
  - `const deferredFilter = useDeferredValue(filterQuery)` для неблокирующего ввода; разбиение терминов подсветки (`splitQueryTerms`) выполняется **один раз** в `useMemo` на запрос, а не внутри каждой ячейки.
- **Виртуализация длинных лент чата (`> 50` элементов):**
  - При `items.length <= 50` рендер остаётся прямым (нулевые накладные расходы для коротких чатов и полная совместимость с существующими тестами).
  - При `items.length > 50` включается оконный виртуализатор с кэшированием измеренных высот элементов (`ResizeObserver` → `Map<itemId, number>`, оценка по умолчанию `120px`) и `VirtualSpacer` сверху/снизу; якорный переход к сообщению (`focusTarget`, цитата `anchor.kind === "message"`) и автопрокрутка к низу рассчитывают позицию по сумме высот и гарантированно монтируют целевой элемент.
- **SWR/TTL-кэш `renderer/lib/query-cache.ts`:**
  - Реализовать легковесный клиентский кэш с поддержкой:
    - `ttlMs` (по умолчанию `15_000 мс` для `contexts.list` и `spaces.list`, `10_000 мс` для `contexts.active`);
    - дедупликации параллельных запросов (`inFlight: Map<string, Promise<T>>`);
    - фонового обновления (stale-while-revalidate) при устаревании записи;
    - хелпера `mapWithConcurrency(items, 4, fn)` (ограничение до 4 одновременных запросов вместо лавины `1 + N` в `ShareContextDialog`);
    - префиксной инвалидации `invalidate(prefix)` при `createContext`, `updateContext`, `addContextMembers`, `removeContextMember`, `shareContext`, `revokeContextShare`, событиях `spaces.updated`/`space.revoked`, и полного `clear()` при `logout`/смене сессии.

**Альтернативы:**
- Подключить `@tanstack/react-virtual` с ослаблением CSP (`'unsafe-inline'`) — **отвергнуто**: категорически запрещено правилами безопасности (`src/main/csp.ts` неизменен, 0 inline `style="..."`).
- Ввести серверный агрегирующий эндпоинт `contexts.listAll` вместо клиентского кэша — **отвергнуто**: клиент не может в одностороннем порядке менять протокол `megabrain-core`; `query-cache.ts` + ограниченный параллелизм устраняют повторные всплески немедленно в рамках существующего протокола.

## Risks / Trade-offs

- **[Асинхронная загрузка грамматики CodeMirror создаёт короткую задержку подсветки (< 50 мс) при первом открытии языка]** → Митигация: текст файла отображается немедленно без подсветки и плавно подсвечивается сразу после `Compartment.reconfigure`, а загруженные грамматики кэшируются в памяти на всю сессию.
- **[Задержка обновления счётчика слов/структуры в `DocxEditorPane` на 300 мс]** → Митигация: флаг `dirty` (для активации кнопки «Сохранить» и защиты от закрытия) обновляется синхронно через `doc.eq()`, а при нажатии «Сохранить» состояние читается напрямую из актуального `editor.getJSON()` без ожидания таймера дебаунса.
- **[Неточность оценки высот нерендеренных сообщений в виртуализированной ленте чата > 50 элементов]** → Митигация: сохранение фактических измеренных высот в `Map<id, height>` при прокрутке, коррекция сдвига при переходе к якорю (`focusMessageId`) и порог включения `> 50` элементов.
- **[Устаревшие данные в `query-cache.ts` после изменений другим пользователем Space]** → Митигация: короткий TTL (10–15 с), SWR-обновление в фоне при повторном открытии и немедленная инвалидация на локальных мутациях и серверных событиях `spaces.updated`/`space.revoked`.
- **[Ограничение памяти `ExecutorHost` (`--max-old-space-size=1024`) при одновременном парсинге нескольких тяжёлых XLSX/DOCX]** → Митигация: сохраняются строгие лимиты 10 МБ на файл и защита от ZIP-бомб; в случае краша воркера `ExecutorHost` изолированно перезапускается, не роняя главный процесс Electron.

## Migration Plan

1. Выделить `code-editor-language.ts`, перевести `CodeEditor` на `React.lazy` и динамические грамматики; проверить уменьшение стартового чанка через `pnpm build:renderer`.
2. Внедрить коалесценцию дельт в main, пропуск повторного `StreamEvent.safeParse`, `dialog-store.ts`, изоляцию `<ChatComposer>`, мемоизацию `Markdown`/строк и ref-стабилизацию `WorkspaceSearchPalette`.
3. Оптимизировать `DocxEditorPane` (`doc.eq()` + дебаунс `descendants`), однократный `SpaceFiles.extract`, вынос DOCX/XLSX/PDF в `ExecutorHost` с `Uint8Array` и оперативный LRU-кэш в `SpaceActions`, синхронно обновив `docs/architecture.md`.
4. Внедрить CSP-безопасную виртуализацию (`VirtualSpacer` в `globals.css`) в `TablePreviewPane` и длинных чатах (`> 50`), а также `renderer/lib/query-cache.ts` в `ContextBar`/`ShareContextDialog`.
5. Откат каждого из 4 независимых слоёв возможен без затрагивания сохранённых данных пользователя и серверных контрактов.
