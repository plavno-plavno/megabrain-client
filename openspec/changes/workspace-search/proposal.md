# Proposal

## Why

По мере роста числа личных диалогов, совместных пространств (Spaces), тредов, документов и артефактов агентов пользователям `megabrain-client` становится всё сложнее находить нужные обсуждения, конкретные сообщения в истории и файлы без ручного перебора разделов. Единый полнотекстовый поиск по рабочему пространству через командную палитру (`Cmd/Ctrl+K`) и кнопку в боковом меню решает задачу быстрого поиска по всем доступным пользователю сущностям на сервере (чатам, пространствам, тредам и файлам) с мгновенным переходом к найденному сообщению или к встроенному предпросмотру файла в правой 60% сплит-панели без локального кэширования содержимого на диске и без ослабления CSP (концепт 4.1, 4.2, 4.4, 11.10 (новый)).

## What Changes

- **Общий контракт поиска со шлюзом и транспорт в главном процессе (`src/shared/search.ts`, `src/main/search.ts`, `src/main/core.ts`):**
  - Типизированные Zod-схемы сообщений клиент↔шлюз для `search.query`, `search.results` (с `totalByCategory`, массивом `SearchHit`, диапазонами подсветки `titleHighlights` / `snippetHighlights` и флагом пагинации `hasMore`), а также `search.context` и `search.context.result` для загрузки исторического контекста вокруг сообщений за пределами последних 1 000 сообщений или при занятости harness'а (`conflict`).
  - Новый канал запросов `WorkspaceSearch` (`src/main/search.ts`), реализующий интерфейс `RequestChannel` и подключаемый в `ClientCore` (`src/main/core.ts`) по образцу `Conversations` и `SpaceFiles`: корреляция по `requestId`, таймауты, отмена активных запросов при потере связи или выходе (`session.logout`), и нулевое кэширование содержимого сообщений или файлов на диске.
  - Безопасное отклонение или нормализация некорректных полей ответа сервера, строго текстовые сниппеты без сырого HTML.
- **Узкий IPC-слой, preload и перехват `Cmd/Ctrl+K` из HTML-предпросмотра (`src/shared/ipc.ts`, `src/preload/preload.ts`, `src/shared/ui.ts`, `src/main/page-preview.ts`, `src/main/main.ts`):**
  - Два новых Zod-валидируемых канала в `MAIN_INVOKE` (`.strict()`): `search.query` (`window.megabrain.searchWorkspace`) и `search.context` (`window.megabrain.getSearchContext`) с проверкой отправителя главного окна (`app://ui`).
  - Новое событие `UiEvent` `{ kind: "shortcut.search" }`, отправляемое `PagePreviewManager` через обработчик `before-input-event` при нажатии `Cmd/Ctrl+K` внутри сфокусированного `WebContentsView` HTML-предпросмотра — без выдачи каких-либо прав или `contextBridge` в `src/preload/page-preview-preload.ts`.
  - Синхронное документирование новых методов в таблице `### window.megabrain` файла `docs/architecture.md` (контролируется `src/shared/architecture-doc.test.ts`).
- **Командная палитра поиска по рабочему пространству (`renderer/components/workspace-search.tsx`, `renderer/components/app.tsx`):**
  - Точки входа: глобальное сочетание `Cmd/Ctrl+K` (включая фокус внутри HTML `WebContentsView` и любых экранов после входа) и кнопка «Поиск» в боковом меню (иконка в компактном сайдбаре, подпись и бейдж хоткея в развёрнутом).
  - Командная палитра (`role="dialog" aria-modal="true"`) с синхронным вызовом `usePagePreviewOcclude(open)` для мгновенного скрытия нативного `WebContentsView` без артефактов z-порядка, дебаунсом запросов (~180 мс) с отменой устаревших ответов, вкладками фильтрации категорий («Все», «Чаты», «Пространства и треды», «Файлы») со счётчиками, переключателем «Только это пространство» при нахождении внутри Space, группировкой выдачи, безопасной React-подсветкой `<mark>` по серверным диапазонам (`titleHighlights` / `snippetHighlights`, без `dangerouslySetInnerHTML` и без ослабления `src/main/csp.ts`), клавиатурной навигацией (`ArrowUp`/`ArrowDown`/`Enter`/`Escape`/`Tab`), подгрузкой страниц (`hasMore`), состояниями пустого ввода / загрузки / пустой выдачи / ошибки / офлайна / отозванного доступа и поддержкой RTL.
  - Исправление конфликтов клавиатуры: защита обработчика `Escape` в `FileContentPane` (`renderer/components/markdown-preview.tsx`) условием `!e.defaultPrevented && !occluded`, чтобы `Escape` закрывал палитру поиска без закрытия открытой под ней панели предпросмотра Markdown/кода; сброс `ctrlDownRef` в `SpaceThreadView` (`renderer/components/space-thread.tsx`) при потере фокуса и комбинации `Ctrl+K`, чтобы сочетание никогда не вызывало меню выбора агента по `Ctrl`.
- **Единый контроллер навигации по результатам поиска и уведомлениям (`renderer/components/app.tsx`, `space-workspace.tsx`, `space-thread.tsx`, `space-files.tsx`, `markdown-preview.tsx`):**
  - Единый `NavTarget` с уникальным `nonce` для всех 5 типов целей (личный чат/сообщение, пространство, тред/сообщение пространства, личный файл/артефакт, файл/артефакт пространства), объединяющий переходы из палитры поиска и существующие клики по системным уведомлениям ОС `{ kind: "navigate", spaceId, threadId, focusMessageId }`.
  - Переход к личному чату/сообщению: переключение диалога (`conversations.switch`) → экран `"dialog"` → подавление автопрокрутки вниз → прокрутка `[data-message-id="..."]` в центр с кратковременным визуальным импульсом подсветки; если сообщение старше окна в 1 000 сообщений или harness занят (`conflict`), вызов `search.context` и отображение режима просмотра исторического контекста с баннером и кнопкой «Вернуться к последним».
  - Переход к пространству или треду/сообщению пространства: открытие `{ kind: "space", spaceId }` → вкладка `"threads"` → выбор `threadId` → прокрутка `[data-message-id="..."]` в центр с импульсом подсветки и fallback на `search.context` для сообщений за пределами окна 1 000 сообщений.
  - Переход к файлу или артефакту (личному или пространства): немедленное закрытие палитры поиска → переход в `"files"` или `{ kind: "space", spaceId, tab: "files" }` → автоматический выбор раздела (`inbox/` | `docs/` | `artifacts/`) → открытие файла в **правой 60% встроенной сплит-панели (`FilePreviewPane`, `w-[60%]`)** с автоподбором `.report.json` для HTML-артефактов и опциональной подсветкой искомого запроса в текстовом/кодовом предпросмотре; никаких модальных окон или попапов для предпросмотра файлов.
- **Локализация и документация:** добавление всех новых строк во все 8 словарей (`en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`) и `renderer/lib/i18n/keys.json` (`pnpm i18n:keys --check`), обновление `docs/architecture.md` и `docs/concept/megabrain2-concept.md` (разделы 4.4 и 11.10 (новый)).

### Что отложено на следующие этапы (Этап 2+)

- **Поиск по локальным папкам рабочей станции (`fs.*`) в палитре:** индексация и поиск по локально примонтированным каталогам пользователя через `device.call` / `fs.search` непосредственно из командной палитры отложены; на этапе 1 палитра ищет только по серверным данным платформы.
- **Семантические / векторные фильтры и гибридный поиск с настройкой весов:** переключение между лексическим и векторным поиском, фильтры по автору, дате и MIME-типу в UI палитры.
- **Сохранённые поисковые запросы и пресеты (saved search presets):** закрепление фильтров, история последних запросов, синхронизируемая между устройствами.
- **Поиск по архивированным пространствам (archived Spaces):** включение архивных пространств в выдачу и режим чтения их истории/файлов.

## Capabilities

### New Capabilities

- `workspace-search-ui`: командная палитра глобального поиска по рабочему пространству (`Cmd/Ctrl+K` и кнопка в боковом меню), протокольный клиент `search.query` / `search.context` через шлюз и узкий IPC без локального кэширования контента, безопасная подсветка совпадений, клавиатурная навигация, единый контроллер перехода к чатам, пространствам, тредам, сообщениям (включая исторический контекст) и файлам/артефактам в правой 60% встроенной сплит-панели `FilePreviewPane`.

### Modified Capabilities

<!-- Спецификации в openspec/specs/ отсутствуют (`openspec list --specs` пуст); новая capability согласована с незаархивированными изменениями stage-1-desktop-client, collaborative-spaces, thread-notifications-and-receipts и generic-page-agent. -->

## Impact

- **Общие контракты и IPC:** `src/shared/search.ts` (новый), `src/shared/ipc.ts`, `src/shared/ui.ts`, `src/preload/preload.ts` (`searchWorkspace`, `getSearchContext`). `src/preload/page-preview-preload.ts` остаётся без `contextBridge` и без новых прав.
- **Главный процесс:** `src/main/search.ts` (новый `RequestChannel`), `src/main/core.ts` (подключение `search`), `src/main/main.ts` (регистрация обработчиков `search.query` / `search.context`), `src/main/page-preview.ts` (перехват `Cmd/Ctrl+K` через `before-input-event` → `{ kind: "shortcut.search" }`). `src/main/csp.ts` остаётся без изменений.
- **Renderer UI:** `renderer/lib/api.ts`, `renderer/components/workspace-search.tsx` (новый), `renderer/components/app.tsx`, `renderer/components/space-workspace.tsx`, `renderer/components/space-thread.tsx`, `renderer/components/space-files.tsx`, `renderer/components/markdown-preview.tsx`, `renderer/components/code-editor.tsx`, `renderer/lib/i18n/*`.
- **Межрепозиторный контракт (`megabrain-core`):** серверная сторона протокола `search.query` / `search.results` и `search.context` / `search.context.result` (capability поиска в `megabrain-core`, change `workspace-search`).
- **Документация и тесты:** `docs/architecture.md` (проверяется `src/shared/architecture-doc.test.ts`), `docs/concept/megabrain2-concept.md`, `test/mocks/mock-gateway.ts`, модульные/компонентные/интеграционные тесты Vitest, e2e-тесты Playwright для Electron, проверка покрытия `MB_CHANGE=workspace-search pnpm coverage:scenarios` и `pnpm i18n:keys --check`.
