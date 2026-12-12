# Design

## Context

Мотивация и границы изменения описаны в [proposal.md](proposal.md); наблюдаемые требования зафиксированы в спецификации [workspace-search-ui](specs/workspace-search-ui/spec.md).

Текущее состояние `megabrain-client` и ограничения, определяющие архитектуру решения:

- **Слой запросов со шлюзом (`src/main/core.ts`, `src/main/conversations.ts`, `src/main/space-files.ts`, `src/main/spaces.ts`):** внепотоковые запросы к шлюзу реализованы через интерфейс `RequestChannel` (`onRaw`, `onError`, `abortAll`), зарегистрированный в `ClientCoreOptions` (`files`, `conversations`, `spaces`) и опрашиваемый в `ClientCore.channels()` при поступлении сообщений и ошибок, а также при обрыве соединения и выходе (`logout`).
- **Поверхность IPC и документация (`src/shared/ipc.ts`, `src/preload/preload.ts`, `src/shared/ipc.test.ts`, `src/shared/architecture-doc.test.ts`):** фиксированная таблица `MAIN_INVOKE` со строгими Zod-кортежами (`.strict()`); автотест `ipc.test.ts` проверяет точное совпадение каналов в `preload.ts` и отсутствие опасных подстрок (`token|fs\.|file\.read|readFile|gateway|raw|exec`), а `architecture-doc.test.ts` сверяет список методов `window.megabrain` в `src/preload/preload.ts` с таблицей `### window.megabrain` в `docs/architecture.md`.
- **Нативный HTML-предпросмотр и окклюзия (`src/main/page-preview.ts`, `src/preload/page-preview-preload.ts`, `renderer/components/page-preview-occlusion.tsx`):** `PagePreviewManager` управляет нативным `WebContentsView` поверх DOM главного окна. Его preload намеренно лишён `contextBridge` и прав IPC. Для синхронного скрытия нативного слоя при открытии модальных оверлеев уже существует `PagePreviewOcclusionProvider` и хук `usePagePreviewOcclude(active)` (плюс страховочный `MutationObserver` на `[role="dialog"][aria-modal="true"]`).
- **Зафиксированные особенности и шероховатости текущих компонентов:**
  - В `renderer/components/markdown-preview.tsx` компонент `HtmlFilePreviewPane` проверяет `if (e.key !== "Escape" || e.defaultPrevented || occluded) return;`, однако `FileContentPane` (строка 830, просмотр Markdown/текста/кода/документов) сейчас вызывает `onClose()` по любому `Escape` без проверки `e.defaultPrevented` и `occluded` — это закрыло бы открытый предпросмотр одновременно с закрытием палитры поиска.
  - В `renderer/components/space-thread.tsx` (строки 895–959) композер отслеживает одиночное нажатие и удержание `Control` через `ctrlDownRef` / `ctrlComboUsedRef` / `ctrlHoldTimerRef` для переключения целевого агента и открытия `ctrl-agent-picker`. Если глобальный перехват `Ctrl+K` переводит фокус из `<textarea>` в палитру до события `keyup(Control)`, `ctrlDownRef` может остаться не сброшенным.
  - В `renderer/components/app.tsx` (`Dialog`, строки 708–712) и `renderer/components/space-thread.tsx` отсутствует атрибут `data-message-id` на карточках сообщений, автопрокрутка всегда тянет ленту к концу при изменении `items.length`, а событие `{ kind: "navigate", spaceId, threadId, focusMessageId }` в `App` сейчас отбрасывает `focusMessageId`.
  - В `renderer/components/space-files.tsx` (строки 404–407) эффект `useEffect(() => { setConfirming(null); setPreviewTarget(null); }, [section, spaceId])` сбрасывает `previewTarget` при смене `section`; при программном переходе из поиска к файлу в другом разделе это необходимо корректно согласовать.
- **Строгая CSP (`src/main/csp.ts`) и правило предпросмотра файлов (`AGENTS.md`):** `default-src 'none'`, `frame-src 'none'`, запрет `unsafe-inline` и сырого HTML; любой встроенный предпросмотр файла открывается исключительно в правой сплит-панели `FilePreviewPane` шириной `w-[60%]` без `role="dialog"`, `fixed inset-0` и всплывающих окон.
- **Окно истории диалога (`src/shared/conversations.ts`):** `conversations.switched` и `conversations.transcript` ограничены последними 1 000 сообщениями (`max(1000)`), а `conversations.switch` при активном запуске harness'а возвращает код ошибки `conflict`.

## Goals / Non-Goals

**Goals:**
- Реализовать клиентскую сторону канонического WS-протокола `search.query` / `search.results` и `search.context` / `search.context.result` в строгом соответствии с контрактом `megabrain-core` и нулевым кэшированием содержимого на диске.
- Обеспечить безотказный вызов палитры по `Cmd/Ctrl+K` (включая фокус в `WebContentsView` без ослабления `page-preview-preload.ts`) и из бокового меню (развёрнутого и компактного), с синхронным скрытием HTML-предпросмотра и без клавиатурных конфликтов (`Escape` в `FileContentPane`, `Ctrl` в `SpaceThreadView`).
- Построить единый контроллер навигации с уникальным `nonce`, покрывающий все 5 типов целей поиска и уведомления ОС (`focusMessageId`), с фокусировкой сообщений, режимом исторического контекста и открытием файлов/артефактов строго в правой 60% сплит-панели `FilePreviewPane`.
- Гарантировать XSS-безопасную подсветку совпадений через React `<mark>` без ослабления CSP, полную поддержку RTL и всех 8 дополнительных локалей.

**Non-Goals:**
- Серверная индексация, ранжирование и проверка RBAC/прав доступа (ответственность `megabrain-core`).
- Поиск по локальным каталогам рабочей станции (`fs.*`), семантические/векторные фильтры, сохранённые пресеты поиска и поиск по архивным пространствам (отложены на этап 2+, см. [proposal.md](proposal.md)).
- Локальное персистентное кэширование истории сообщений, сниппетов или поискового индекса в профиле Electron.

## Decisions

### 1. Общие схемы протокола поиска (`src/shared/search.ts`) и канал `WorkspaceSearch` (`src/main/search.ts`)

Вводится модуль `src/shared/search.ts` без зависимостей от Node.js и Electron (используется и в `main`, и в `renderer`):

- **Схемы запросов и ответов WS-протокола:**
  - `SearchHitKind = z.enum(["space", "conversation", "personal_message", "thread", "thread_message", "file"])`
  - `SearchScope = z.enum(["personal", "space"])`
  - `SearchFileSection = z.enum(["inbox/", "docs/", "artifacts/"])`
  - `SearchHighlightRange = z.object({ start: z.number().int().nonnegative(), end: z.number().int().nonnegative() })`
  - `SearchAuthor = z.object({ kind: z.enum(["user", "agent"]), id: z.string().min(1).max(200), name: z.string().max(200).optional() })`
  - `SearchHit = z.object({ id: z.string().min(1).max(300), kind: SearchHitKind, scope: SearchScope, spaceId: SpaceId.optional(), spaceTitle: z.string().max(200).optional(), spaceRole: SpaceRole.optional(), conversationId: z.string().min(1).max(100).optional(), conversationTitle: z.string().max(200).optional(), threadId: ThreadId.optional(), threadTitle: z.string().max(200).optional(), messageId: z.string().min(1).max(200).optional(), seq: z.number().int().positive().optional(), filePath: SpacePath.optional(), section: SearchFileSection.optional(), mediaType: z.string().max(200).optional(), reportPath: SpacePath.optional(), title: z.string().max(500), snippet: z.string().max(1000), titleHighlights: z.array(SearchHighlightRange).max(100), snippetHighlights: z.array(SearchHighlightRange).max(100), author: SearchAuthor.optional(), updatedAt: z.string().max(40), score: z.number().finite() })`
  - `SearchTotalByCategory = z.object({ spaces: z.number().int().nonnegative(), chats: z.number().int().nonnegative(), threads: z.number().int().nonnegative(), files: z.number().int().nonnegative() })`
  - `SearchQueryInput` (используется в IPC и в WS-кадре `search.query`): `z.object({ query: z.string().trim().min(1).max(200), types: z.array(SearchHitKind).min(1).max(6).optional(), spaceId: SpaceId.optional(), limit: z.number().int().min(1).max(50).optional(), offset: z.number().int().min(0).max(10_000).optional() }).strict()`
  - `SearchResultsReply`: `z.object({ type: z.literal("search.results"), requestId, query: z.string().max(200), totalByCategory: SearchTotalByCategory, hits: z.array(SearchHit).max(50), hasMore: z.boolean() })`
  - `SearchContextInput` (используется в IPC и в WS-кадре `search.context`): `z.object({ scope: SearchScope, spaceId: SpaceId.optional(), conversationId: z.string().min(1).max(100).optional(), threadId: ThreadId.optional(), messageId: z.string().min(1).max(200), seq: z.number().int().positive().optional(), radius: z.number().int().min(1).max(100).optional() }).strict().superRefine(...)` — дополнительно проверяет, что при `scope === "space"` заданы `spaceId` и `threadId`, а при `scope === "personal"` задан `conversationId` и не переданы `spaceId`/`threadId`.
  - `SearchContextReply`: `z.object({ type: z.literal("search.context.result"), requestId, scope: SearchScope, spaceId: SpaceId.optional(), conversationId: z.string().min(1).max(100).optional(), threadId: ThreadId.optional(), focusMessageId: z.string().min(1).max(200), messages: z.array(ShownMessage).max(250), hasOlder: z.boolean(), hasNewer: z.boolean() })`
- **Класс `WorkspaceSearch` (`src/main/search.ts`) реализует `RequestChannel`:**
  - Хранит `pending: Map<string, Pending>` в оперативной памяти (без записи на диск).
  - Формирует `requestId = "s-" + randomUUID()`, подставляет дефолты протокола (`limit ?? 20`, `offset ?? 0` для `search.query`; `radius ?? 25` для `search.context`) и отправляет кадр через `core.sendRequest(m)`.
  - Если `send` вернул `false` — мгновенный отказ с `WorkspaceSearchError("offline", "no connection to the server")`.
  - Таймаут запроса по умолчанию `15_000 ms` (`WorkspaceSearchError("timeout", ...)`).
  - `onRaw(raw)` перехватывает `type === "search.results"` и `type === "search.context.result"`, валидирует через Zod и разрешает ожидающий промис (при невалидном ответе отклоняет ожидающий запрос по `requestId` с `WorkspaceSearchError("invalid_response", ...)`, не роняя соединение).
  - `onError(e)` перехватывает серверные кадры `error` с `e.ref`, совпадающим с ключом в `pending`, и отклоняет с `WorkspaceSearchError(e.code, e.message)`.
  - `abortAll(reason)` очищает все таймеры и отклоняет ожидающие запросы кодом `"unavailable"`.
  - Подключается в `ClientCoreOptions` как `readonly search?: RequestChannel` и включается в `ClientCore.channels()` в `src/main/core.ts`.

**Альтернативы:**
- Отдельный HTTP-эндпоинт в обход WebSocket — **отвергнуто**: весь клиентский обмен данными с `megabrain-core` (`files.*`, `conversations.*`, `threads.*`) идёт поверх единого аутентифицированного `wss` (`megabrain.v1`), что переиспользует жизненный цикл сессии, TLS/CA и обработку обрывов.
- Локальный полнотекстовый кэш (SQLite/JSON в профиле Electron) — **отвергнуто**: нарушает принцип тонкого клиента и политику безопасности (нулевое хранение содержимого сообщений и файлов на диске), рассинхронизируется при отзыве прав в пространствах.

### 2. Узкий IPC-слой, документация и перехват `Cmd/Ctrl+K` из `WebContentsView`

- **Новые каналы `MAIN_INVOKE` (`src/shared/ipc.ts`) и методы `window.megabrain` (`src/preload/preload.ts`, `renderer/lib/api.ts`):**

| Метод `window.megabrain` | Канал `MAIN_INVOKE` | Аргументы (`.strict()`) | Назначение |
|---|---|---|---|
| `searchWorkspace` | `search.query` | `SearchQueryInput` (`{ query, types?, spaceId?, limit?, offset? }`) | Выполнить серверный поиск по рабочему пространству через шлюз |
| `getSearchContext` | `search.context` | `SearchContextInput` (`{ scope, spaceId?, conversationId?, threadId?, messageId, seq?, radius? }`) | Загрузить окно сообщений вокруг целевого сообщения для исторического просмотра |

  - Имена каналов `search.query` и `search.context` соответствуют ограничениям `src/shared/ipc.test.ts` (только буквы и точка, без запрещённых подстрок).
  - Обработчики в `src/main/main.ts` оборачивают результат в стандартный `Result<T>` (`{ ok: true, value }` / `{ ok: false, error: { code, message } }`), используя `WorkspaceSearchError`.
  - В `docs/architecture.md` добавляются обе строки в таблицу `### window.megabrain` и строка про поиск в модель угроз (синхронность проверяет `src/shared/architecture-doc.test.ts`).

- **Глобальное сочетание `Cmd/Ctrl+K`, включая фокус в HTML `WebContentsView`:**
  - В `src/shared/ui.ts` тип `UiEvent` расширяется вариантом `{ readonly kind: "shortcut.search" }`.
  - В `src/main/page-preview.ts` внутри `bindWebContentsEvents(slot, wc)` добавляется обработчик нативного события `wc.on("before-input-event", (event, input) => ...)`:
    - проверяет `input.type === "keyDown" && !input.alt && !input.shift && (input.meta || input.control)` и `(input.key.toLowerCase() === "k" || input.code === "KeyK")` (поддержка и латинской, и кириллической/нелатинской раскладок);
    - вызывает `event.preventDefault()`, переводит фокус на `slot.window.webContents` (если окно не уничтожено) и отправляет `this.d.emit({ kind: "shortcut.search" })`.
  - Файл `src/preload/page-preview-preload.ts` **не изменяется** и сохраняет нулевую поверхность возможностей (без `contextBridge` и без новых IPC-сообщений).
  - В `renderer/components/app.tsx` регистрируется глобальный `window.addEventListener("keydown", ...)` (только при `signedIn`): при `(e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === "k" || e.code === "KeyK")` вызывает `e.preventDefault()` и переключает/открывает палитру поиска (при повторном нажатии, когда палитра уже открыта, удерживает фокус в поле ввода и выделяет текст, либо закрывает — принимаем стандартное поведение командных палитр: открывает при закрытой, закрывает при повторном `Cmd/Ctrl+K`). Также подписка на `a.onEvent` открывает палитру по `{ kind: "shortcut.search" }`.

**Альтернативы:**
- Отправка `Cmd/Ctrl+K` из `src/preload/page-preview-preload.ts` — **отвергнуто**: нативный `before-input-event` в главном процессе работает на уровне Chromium до JS страницы (страница не сможет его перехватить через `stopPropagation`) и вообще не требует расширять preload недоверенного контента.
- Регистрация `globalShortcut.register("CommandOrControl+K")` — **отвергнуто**: перехватывает системное сочетание клавиш во всех других приложениях ОС, когда `megabrain-client` не в фокусе.

### 3. Командная палитра `WorkspaceSearchPalette`, безопасная подсветка и клавиатурные фиксы

- **Компонент `renderer/components/workspace-search.tsx`:**
  - Монтируется внутри `<PagePreviewOcclusionProvider>` в `App` при `signedIn`.
  - Синхронно вызывает `usePagePreviewOcclude(open)`: как только `open === true`, нативный `WebContentsView` немедленно скрывается (`setPagePreviewVisible({ previewId, visible: false })`), полностью исключая перекрытие палитры.
  - Разметка диалога: контейнер с `role="dialog"`, `aria-modal="true"`, `aria-label={t("Поиск по рабочему пространству")}`, `data-testid="workspace-search-dialog"`. Клик по полупрозрачной подложке закрывает палитру. Примечание: командная палитра сама по себе является поисковым диалогом (а **не** предпросмотром файла) и закрывается немедленно при выборе файла до открытия `FilePreviewPane`.
  - **Кнопка запуска в боковом меню (`renderer/components/app.tsx`):** кнопка `data-testid="nav-search"` размещается вверху `<nav>` (над или первой среди пунктов навигации): в компактном сайдбаре (`compact === true`) — квадратная кнопка `size-10` только с иконкой `Search` и `title`/`aria-label`; в развёрнутом — полная строка с иконкой, текстом `t("Поиск")` и бейджем `<kbd>` (`⌘K` на macOS, `Ctrl+K` на Linux/Windows) с логическим классом `ms-auto`.
  - **Дебаунс, отмена гонок и пагинация:**
    - Изменение `query` запускает таймер `180 ms` (`SEARCH_DEBOUNCE_MS`); переключение вкладки категории, переключатель «Только это пространство», кнопка «Повторить» и «Показать ещё» выполняются немедленно.
    - Монотонный счётчик `seqRef`: ответ с `seq !== seqRef.current` отбрасывается.
    - Маппинг вкладок категорий на параметр `types` запроса `search.query`:
      - `"all"` → `types` не передаётся (счётчик `spaces + chats + threads + files`);
      - `"chats"` → `["conversation", "personal_message"]` (счётчик `chats`);
      - `"spaces"` → `["space", "thread", "thread_message"]` (счётчик `spaces + threads`);
      - `"files"` → `["file"]` (счётчик `files`).
    - Переключатель «Только это пространство» (`data-testid="search-scope-space"`) показывается, только когда передан `activeSpaceId` (пользователь находится на экране `{ kind: "space", spaceId }`). При получении `space.revoked` (с `reason !== "role_changed"`) для этого `spaceId` переключатель автоматически выключается и показывается информационная строка об отзыве доступа.
    - При `hasMore === true` внизу списка показывается кнопка «Показать ещё» (`data-testid="search-load-more"`), запрашивающая `offset = hits.length` и объединяющая новые элементы с дедупликацией по `hit.id`.
    - При `session.logout` или выходе из `signedIn` состояние палитры (`query`, `hits`, `totalByCategory`, `error`) немедленно очищается, палитра закрывается.
  - **Безопасная подсветка совпадений (`splitHighlights` в `renderer/components/workspace-search.tsx`):**
    - Чистая функция `splitHighlights(text: string, ranges: readonly SearchHighlightRange[]): readonly { text: string; matched: boolean }[]`:
      1. Клампинг `start = Math.max(0, Math.min(text.length, r.start))`, `end = Math.max(0, Math.min(text.length, r.end))`, отбрасывание пустых/инвертированных (`start >= end`).
      2. Сортировка по `start` и слияние пересекающихся/смежных интервалов.
      3. Разбиение строки на чередующиеся текстовые фрагменты и `<mark>`-узлы React.
    - Никакого `dangerouslySetInnerHTML`, никакого HTML-парсинга, никаких inline-стилей (`src/main/csp.ts` не изменяется).
  - **Группировка и отображение результатов:**
    - В режиме вкладки «Все» результаты группируются по логическим группам («Пространства», «Чаты», «Треды», «Файлы и артефакты») в порядке присутствия; каждая карточка показывает иконку типа, заголовок с подсветкой, метаданные контекста (название пространства/треда, путь файла/раздел, автор, относительная или короткая дата) и сниппет с подсветкой.
    - Плоский индексированный список видимых элементов обеспечивает предсказуемое перемещение `ArrowDown` / `ArrowUp` (с цикличным переходом), `Enter` (выбор активного элемента) и `Tab` / `Shift+Tab` (навигация по контролам внутри палитры).
    - При нажатии `Escape` обработчик палитры вызывает `e.preventDefault(); e.stopPropagation(); onClose();`.
- **Исправление конфликта `Escape` в `FileContentPane` (`renderer/components/markdown-preview.tsx`):**
  - В `FileContentPane` добавляется `const occluded = usePagePreviewOccluded();`.
  - Обработчик клавиатуры обновляется с `if (e.key === "Escape") onClose();` на `if (e.key !== "Escape" || e.defaultPrevented || occluded) return; onClose();` (полностью идентично `HtmlFilePreviewPane`).
  - Дополнительно проверяется порядок событий: при открытой палитре `occluded === true`, поэтому нажатие `Escape` гарантированно закрывает только палитру, оставляя открытый предпросмотр Markdown/текста/кода/PDF/изображения/HTML нетронутым.
- **Исправление конфликта `Ctrl+K` в `SpaceThreadView` (`renderer/components/space-thread.tsx`):**
  - Выделяется `resetCtrlState()` (очищает `ctrlHoldTimerRef`, сбрасывает `ctrlDownRef.current = false`, `ctrlComboUsedRef.current = false`, `ctrlHoldTriggeredRef.current = false`).
  - Вызывается в `textarea` `onBlur`, в глобальном `window.blur`, и при обнаружении `Ctrl+K` / `Meta+K` (`e.ctrlKey && (e.key.toLowerCase() === "k" || e.code === "KeyK")`), чтобы отпускание `Control` после открытия палитры никогда не переключало `targetAgent` на Оркестратор и не открывало `ctrl-agent-picker`.

### 4. Единый контроллер навигации (`NavTarget`), фокус сообщений, исторический контекст и 60% сплит файлов

- **Унифицированный `NavTarget` с уникальным `nonce` (`renderer/components/app.tsx`):**
  - Заменяет прежний `navTarget: { spaceId: string; threadId?: string } | null` на полную дискриминируемую модель с монотонным `nonce` (позволяет повторно переходить к той же цели или другому сообщению в уже открытом диалоге/треде/разделе файлов):
    - `{ nonce, kind: "personal-chat", conversationId?, focusMessageId?, seq? }`
    - `{ nonce, kind: "space", spaceId }`
    - `{ nonce, kind: "space-thread", spaceId, threadId, focusMessageId?, seq? }`
    - `{ nonce, kind: "personal-file", path, section?, reportPath?, searchQuery? }`
    - `{ nonce, kind: "space-file", spaceId, path, section?, reportPath?, searchQuery? }`
  - Существующее событие ОС `{ kind: "navigate", spaceId, threadId, focusMessageId }` в `App` преобразуется в тот же `NavTarget` (`kind: "space-thread"` с `focusMessageId` либо `kind: "space"`), обеспечивая сквозную фокусировку сообщений и для системных уведомлений!
- **Фокусировка сообщения и подавление автопрокрутки (`Dialog` в `app.tsx` и `SpaceThreadView` в `space-thread.tsx`):**
  - На каждый элемент пользователя и ассистента добавляется атрибут `data-message-id={it.id}`.
  - При активной цели фокуса `(nonce, focusMessageId)` автопрокрутка к концу ленты (`end.current.scrollIntoView`) подавляется.
  - После рендера, когда элемент `[data-message-id="${id}"]` найден в DOM, вызывается `el.scrollIntoView({ block: "center" })` (в `Dialog` при активном Lenis — с остановкой/мгновенным переходом без отката вниз) и выставляется состояние `highlightedMessageId = id` на `2500 ms` (атрибут `data-search-highlighted="true"` + контрастное кольцо/подсветка с учётом `prefers-reduced-motion`).
- **Переход к личному чату/сообщению и исторический контекст (`Dialog` в `app.tsx`):**
  - При выборе `conversation` или `personal_message`:
    1. Палитра закрывается, экран переключается на `"dialog"`.
    2. Если задан `conversationId`, вызывается `api().switchConversation(conversationId)`:
       - Успех (`res.ok`): проверяем наличие `focusMessageId` в `res.value.messages` (последние ≤ 1 000 сообщений). Если найдено (или `focusMessageId` не задан — переход к чату целиком) → очищаем `historicalContext` и устанавливаем цель фокуса в живой ленте `Dialog`. Если `focusMessageId` **не найден** в `res.value.messages` → запрашиваем `api().getSearchContext({ scope: "personal", conversationId, messageId: focusMessageId, seq, radius: 25 })` и переводим `Dialog` в режим исторического контекста.
       - Ошибка `code === "conflict"` (персональный harness занят текущей задачей, переключение диалога невозможно): текущий диалог не разрушается; клиент сразу вызывает `api().getSearchContext({ scope: "personal", conversationId, messageId: focusMessageId, seq, radius: 25 })` и показывает исторический контекст поверх экрана диалога с баннером (указывая, что просмотр открыт в режиме чтения истории, пока текущий диалог активен) и кнопкой «Вернуться к последним».
       - Иная ошибка (`not_found`, `offline` и т.п.): показывается понятное неблокирующее уведомление.
- **Переход к пространству / треду / сообщению треда (`SpaceWorkspace` и `SpaceThreadView`):**
  - При выборе `space`: `setScreen({ kind: "space", spaceId })`.
  - При выборе `thread` или `thread_message` (либо `{ kind: "navigate" }`): `setScreen({ kind: "space", spaceId })`, `SpaceWorkspace` активирует вкладку `"threads"`, выбирает `threadId` и передаёт `focusTarget: { nonce, messageId, seq }` в `SpaceThreadView`.
  - После загрузки треда (`openThread` + применение `dialog`): если `focusTarget.messageId` есть в `dialog.items`, срабатывает прокрутка в центр и импульс подсветки (автопрокрутка вниз и к разделителю непрочитанных уступает явному `focusTarget`). Если `focusTarget.messageId` отсутствует среди последних 1 000 сообщений треда — `SpaceThreadView` запрашивает `api().getSearchContext({ scope: "space", spaceId, threadId, messageId, seq, radius: 25 })` и включает режим исторического контекста.
- **Режим исторического контекста (единый UI-паттерн для `Dialog` и `SpaceThreadView`):**
  - Верхний баннер `data-testid="historical-context-banner"` с заголовком контекста, пояснением (например, «Просмотр исторического фрагмента переписки») и кнопкой «Вернуться к последним» (`data-testid="historical-context-return"`).
  - Отрисовка `messages: ShownMessage[]` в той же стилистике ленты с `data-message-id={m.id}`, прокруткой к `focusMessageId` и импульсом подсветки; индикаторы `hasOlder` / `hasNewer` (подсказка о том, что выше/ниже есть сообщения).
  - Композер отправки в режиме исторического контекста заблокирован/скрыт за подсказкой «Вернитесь к последним сообщениям, чтобы написать», чтобы исключить случайную отправку в неверный контекст.
  - Нажатие «Вернуться к последним» (или смена треда/диалога) немедленно закрывает исторический снимок и возвращает живую ленту.
- **Переход к файлу или артефакту строго в правой 60% сплит-панели (`SpaceFilesPage`, `SpaceWorkspace`, `FilePreviewPane`):**
  - **Инвариант `AGENTS.md`:** палитра поиска (`role="dialog"`) закрывается немедленно в момент выбора файла; сам предпросмотр файла открывается исключительно внутри `FilePreviewPane` (`w-[60%]`, правая сторона горизонтального `flex`-сплита, левая колонка списка файлов видима и интерактивна, без `role="dialog"`, `fixed inset-0` и всплывающих окон).
  - Определение целевого раздела: `hit.section ?? inferSectionFromPath(hit.filePath)` (`"inbox/"` | `"docs/"` | `"artifacts/"`).
  - `App` переключает экран на `"files"` (для `scope: "personal"`) или `{ kind: "space", spaceId }` (для `scope: "space"`, `SpaceWorkspace` переключает `tab` на `"files"`), передавая `targetFile: { nonce, path, section, reportPath?, searchQuery? }` в `SpaceFilesPage`.
  - В `SpaceFilesPage` (`renderer/components/space-files.tsx`):
    - Отслеживается `lastHandledNonceRef`: при поступлении нового `targetFile.nonce` сохраняется ожидающий `pendingFileRef`, устанавливается `section = targetFile.section` и выставляется `previewTarget = { path: targetFile.path, reportPath: targetFile.reportPath, searchQuery: targetFile.searchQuery }`.
    - Существующий эффект очистки `previewTarget` при ручной смене `section` пропускает сброс, если смена раздела инициирована текущим `targetFile.nonce` (чтобы `previewTarget` не обнулялся сразу после открытия из поиска!).
    - Для HTML-артефактов: если `hit.reportPath` уже пришёл с сервера — он передаётся напрямую в `FilePreviewPane`; если отсутствует, то после загрузки списка файлов раздела `artifacts/` срабатывает существующий `findPairedReportPath(previewTarget.path)` и обогащает `reportPath`.
    - В `FilePreviewPane` (`renderer/components/markdown-preview.tsx`) добавляется опциональный проп `highlightQuery?: string`:
      - Для текстовых/кодовых файлов в `CodeEditor` (`renderer/components/code-editor.tsx`) — установка `SearchQuery` через уже установленный пакет `@codemirror/search` (`setSearchQuery`) и прокрутка к первому совпадению.
      - Для Markdown-просмотра (`mode === "preview"`) и read-only текстового извлечения (`PDF`/`DOCX`/`XLSX` `<pre>`) — безопасная подсветка совпадений через React `<mark>` (без `dangerouslySetInnerHTML`), а в read-only текстовом предпросмотре — прокрутка к первому `<mark>`.
      - Для HTML-артефактов `WebContentsView` остаётся полностью изолированным (без внедрения поисковых скриптов в недоверенный HTML).

### 5. Локализация (8 словарей) и поддержка RTL

- Все новые пользовательские строки оборачиваются в `t()` в renderer (`WorkspaceSearchPalette`, `App`, `SpaceThreadView`, `SpaceFilesPage`, баннер исторического контекста).
- Переводы добавляются во все 8 локалей (`en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`), обновляется `renderer/lib/i18n/keys.json` и проверяется через `pnpm i18n:keys --check`.
- Все отступы, иконки и бейджи хоткеев в палитре и баннере используют исключительно логические классы Tailwind (`ms-`, `me-`, `ps-`, `pe-`, `start-`, `end-`, `text-start`) для корректной работы в `ar`/`ur` (`<html dir="rtl">`).

## Risks / Trade-offs

- **Нативный `WebContentsView` может мелькнуть поверх палитры поиска при нажатии `Cmd/Ctrl+K` внутри HTML-предпросмотра** → Снижается синхронным `usePagePreviewOcclude(open)` (плюс резервный `MutationObserver` на `[role="dialog"][aria-modal="true"]`) и переводом фокуса в `mainWindow.webContents` непосредственно в обработчике `before-input-event` до показа палитры.
- **Гонка эффектов `SpaceFilesPage` при переключении раздела (`inbox/` → `docs/` / `artifacts/`) может сбросить `previewTarget`** → Снижается явным разграничением ручного переключения вкладки и навигации по `targetFile.nonce` с покрытием компонентным и e2e-тестами.
- **Пользователь кликает по сообщению из другого личного диалога, пока агент выполняет долгую задачу (`conversations.switch` → `conflict`)** → Вместо ошибки тупика клиент автоматически вызывает `search.context` и открывает фрагмент в безопасном режиме чтения исторического контекста с баннером «Вернуться к последним», не прерывая текущий диалог.
- **Сообщение, найденное сервером, отсутствует в DOM из-за ленивой загрузки треда или окна в 1 000 сообщений** → После завершения загрузки потока выполняется явная проверка наличия `focusMessageId` в `dialog.items` и детерминированный fallback на `search.context`.
- **Некорректные, пересекающиеся или выходящие за границы UTF-16 индексы в `titleHighlights`/`snippetHighlights` от сервера** → Функция `splitHighlights` нормализует, клампит и объединяет диапазоны, гарантируя безопасный рендер React-элементов без исключений и без `dangerouslySetInnerHTML`.
- **Нелатинская раскладка клавиатуры (например, русская, арабская, урду) при нажатии `Cmd/Ctrl+K`** → Обработчики и в `PagePreviewManager` (`before-input-event`), и в `App` (`keydown`) проверяют как `key.toLowerCase() === "k"`, так и физический код клавиши `code === "KeyK"`.

## Migration Plan

1. Добавить `src/shared/search.ts`, расширить `src/shared/ipc.ts`, `src/shared/ui.ts`, `src/preload/preload.ts` и синхронно обновить `docs/architecture.md` и `docs/concept/megabrain2-concept.md`.
2. Реализовать `src/main/search.ts`, подключить `WorkspaceSearch` в `ClientCore` (`src/main/core.ts`) и `src/main/main.ts`, добавить перехват `Cmd/Ctrl+K` в `src/main/page-preview.ts`.
3. Исправить клавиатурные обработчики (`FileContentPane` `Escape` и `SpaceThreadView` `ctrlDownRef`), реализовать `WorkspaceSearchPalette`, единый контроллер `NavTarget`, фокусировку `[data-message-id]`, режим исторического контекста и автооткрытие файлов в `FilePreviewPane` (`w-[60%]`).
4. Добавить переводы во все 8 локалей, расширить `test/mocks/mock-gateway.ts` поддержкой `search.query` / `search.context`, написать модульные, компонентные, интеграционные и Electron e2e-тесты.
5. **Обратная совместимость и откат:** при подключении к шлюзу без реализации `search.query` клиент корректно отображает состояние ошибки в палитре без влияния на остальные экраны; откат сводится к скрытию точки входа поиска и удалению обработчиков `search.*` без миграций данных (дискового кэша нет).
