# Design

## Context

Мотивация и распределение этапов описаны в [proposal.md](proposal.md). Сейчас `megabrain-client` устроен вокруг единственного потока личного harness:
- `src/main/core.ts` хранит один объект `dialog: DialogState`, один `unsent` и передаёт один `CursorStore` в `GatewayConnection` (`src/main/gateway/connection.ts`), который при открытии соединения отправляет `stream.resume { cursor }` без указания потока.
- `src/shared/ipc.ts` и `src/preload/preload.ts` определяют плоские каналы (`dialog.send`, `space.*`, `conversations.*`) без `spaceId`, а `spacePath` ограничивает относительные пути регулярным выражением `/^(inbox|docs|artifacts)\//` с запретом `.` и `..`.
- `src/main/space-files.ts`, `src/main/space-actions.ts` и `renderer/components/space-files.tsx` работают только с личным пространством и не показывают `f.author.user`, хотя поле уже есть в `SpaceFile`.
- `renderer/components/app.tsx` рисует реплики пользователя справа, ответы ассистента — слева, а `src/main/approvals.ts` / `renderer/components/approval.tsx` не показывают контекст пространства, треда и инициатора.

Контракты протокола `megabrain.v1` принадлежат `megabrain-core`, а модели `Space`, `SpaceMember`, `SpaceAgent`, `SpaceConnection` и проверка пересечения прав — `megabrain-cortex`. Как и для `files.*` и `conversations.*`, клиент обязан проверять ответы шлюза локальными Zod-схемами и безопасно работать со старой версией `@megabrain/contracts` через извлечение расширений (`withExtensions`).

## Goals / Non-Goals

**Goals:**
- Поддержать параллельную работу с личным harness и подписанными тредами совместных пространств в одном WebSocket-соединении со шлюзом.
- Сохранить строгую границу IPC (`.strict()`, проверка `spacePath`, отсутствие произвольных путей и чтения локальных файлов из renderer) и обновить `docs/architecture.md` синхронно с тестом `src/shared/architecture-doc.test.ts`.
- Обеспечить изоляцию локальных папок (`roots` и `fs.*` через `device.call` доступны только личному harness).
- Реализовать UI этапа 1 из раздела 7.1–7.2 концепта spaces: список пространств, модальное окно создания, поднавигацию пространства, многопользовательскую ленту треда, `@agent` автодополнение, совместный `Files & Assets` с `author.user` и ролевым ограничением `viewer`, а также контекст пространства в окне согласования.

**Non-Goals:**
- Сравнительный веерный режим `Compare`, доска `Pinned Outcomes` в UI (кроме IPC-схемы `artifacts.pin`), выбор `@file` в поле ввода, предупреждение `steered` (`othersJoinedTurn`) и UI `Collections`/`Datasets` — отложены на фазу 2.
- Автономные сервисные агенты, межпространственная публикация артефактов и SIEM/legal hold — фаза 3.
- Серверная оркестрация `SpaceThreadWorkflow` и выдача capability-токенов (зона ответственности `megabrain-core` и `megabrain-cortex`).

## Decisions

### 1. Обратно-совместимые IPC-каналы и валидация путей (`src/shared/ipc.ts`, `src/preload/preload.ts`)

Расширяются существующие каналы и добавляются новые в `MAIN_INVOKE`:
- **Существующие с опциональным `spaceId`:**
  - `dialog.send`: `{ text, attachments?, spaceId?, threadId?, mentions? }` (`mentions` ограничено массивом строк формата `agent:<id>` или `user:<id>`, max 20).
  - `dialog.retry`: `{ clientMessageId, streamKey? }`.
  - `space.list`: `{ prefix?, spaceId? }`.
  - `space.attachPick`: `{ spaceId? }` (или опциональный объект аргумента с сохранением совместимости пустого вызова).
  - `space.attachPaths`: `{ paths, spaceId? }`.
  - `space.open`, `space.save`, `space.delete`: `{ path: spacePath, spaceId? }`.
  - `conversations.list`, `conversations.switch`: сохраняются без изменений для личной секции (отдельно от `threads.*`, чтобы не ломать существующие контракты и тесты личных диалогов).
- **Новые каналы:**
  - `spaces.list`, `spaces.get { spaceId }`, `spaces.create { title, description? }`.
  - `spaces.members.list { spaceId }`, `spaces.members.add { spaceId, subjectType, subjectId, role }`, `spaces.members.updateRole { spaceId, userId, role }`, `spaces.members.remove { spaceId, userId }`.
  - `spaces.roster.get { spaceId }` (возвращает активных агентов и MCP-подключения пространства).
  - `threads.list { spaceId }`, `threads.create { spaceId, title }`, `threads.open { spaceId, threadId }`, `threads.close { spaceId, threadId }`.
  - `artifacts.pin`: `{ spaceId, path: spacePath, pinned: z.boolean(), threadId? }` — схема и preload-обёртка вводятся сейчас как часть этапа контрактов IPC, без отображения доски Pinned Outcomes до фазы 2.

**Почему так (альтернатива):** Вместо объединения `conversations.*` и `threads.*` в один полиморфный канал разделяем `conversations.*` (личный harness) и `threads.*` (пространства), что сохраняет 100% обратную совместимость `src/main/conversations.test.ts` и чётко разделяет семантику переключения одного личного диалога и мультипоточной подписки на треды. Идентификаторы `spaceId` и `threadId` валидируются строгим паттерном (`^[a-zA-Z0-9_:-]{1,128}$`), исключающим инъекции в ключи и пути.

### 2. Мультипотоковое состояние и курсоры по `streamKey` (`src/main/core.ts`, `src/main/gateway/cursor-store.ts`, `src/shared/dialog.ts`)

- Вводится понятие `streamKey`:
  - `"personal"` — личный поток `HarnessWorkflow`.
  - `thread/{tenant}/{spaceId}/{threadId}` (либо канонический ключ `space:{spaceId}:thread:{threadId}`, согласованный с полем `streamKey` в протоколе шлюза).
- `ClientCore` заменяет одиночное поле `dialog: DialogState` на `dialogs: Map<string, DialogState>` (с ключом `streamKey`, по умолчанию содержащим `"personal"`). Аналогично `unsent` хранится с привязкой к `streamKey`, чтобы неотправленные реплики в треде повторялись с правильными `spaceId` и `threadId`.
- `CursorStore` расширяется интерфейсом `MultiCursorStore` (или обёрткой над `fileCursorStore`), который хранит карту `{ [streamKey: string]: string }` в файле учётной записи с правами `0600` (при миграции старого строкового курсора он автоматически переносится под ключ `"personal"`).
- `GatewayConnection` ведёт `seen` (`Set<string>`) раздельно по `streamKey`, а при переподключении отправляет:
  1. `stream.resume` с курсором `"personal"`,
  2. `space.subscribe { spaceId, threadId, cursor }` для каждой активной подписки треда.
- События шлюза (`StreamEvent`, `StreamSnapshot`) маршрутизируются по `e.streamKey ?? "personal"` (или по паре `(e.spaceId, e.threadId)`). Если подписка была закрыта или отозвана (`space.member_removed`, `space.archived`), main удаляет поток из активных подписок, очищает его курсор и отправляет UI-событие сброса/обновления доступа.

**Альтернатива:** Отдельные WebSocket-соединения на каждое пространство отвергнуты, так как концепт (`megabrain-spaces-concept.md` §5.3) и правило единого исходящего соединения требуют мультиплексирования поверх одного `wss`-канала `megabrain.v1`.

### 3. Атрибуция `author` и модель `DialogItem` (`src/shared/dialog.ts`, `src/shared/space-files.ts`, `src/shared/conversations.ts`)

- Вводится общий тип `MessageAuthor`:
  `{ readonly kind: "user" | "agent"; readonly id: string; readonly name: string; readonly role?: SpaceRole; readonly agentVersion?: number }`.
- `DialogItem` (для `kind: "user" | "assistant" | "tool"`) и `ShownMessage` получают опциональное поле `author?: MessageAuthor`, а `Approval` — опциональные `spaceId?`, `spaceTitle?`, `threadId?`, `threadTitle?`, `initiatedBy?`.
- `withExtensions` в `src/shared/space-files.ts` (или новом `src/shared/protocol-ext.ts`) извлекает и валидирует Zod-схемами поля `streamKey`, `spaceId`, `threadId`, `author`, `spaceTitle`, `threadTitle`, `initiatedBy` из сырого JSON-сообщения шлюза, если текущая версия `@megabrain/contracts` их ещё отбрасывает.
- В `applyDialogEvent` событие `local.user` в треде пространства заполняет `author` из профиля текущей сессии (`email`/имя, `role`), а `assistant.delta` / `assistant.message` сохраняют `author` агента (при отсутствии `author` в повторном `delta` сохраняется уже установленный `author`).

### 4. Совместный интерфейс в Renderer (`renderer/components/`)

- **Боковая панель (`renderer/components/app.tsx` + `spaces-nav.tsx`):**
  - Верхняя часть остаётся личной секцией (`Диалог`, `Файлы`, `Папки`, `Журнал`, `Уведомления`, личные `Диалоги`, `Активные задачи`).
  - Ниже добавляется секция `Пространства` с кнопкой `+` (доступна при `canCreateSpace`) и списком пространств с индикатором активных запусков / непрочитанных событий.
  - Модальное окно `NewSpaceModal` создаёт пространство (`title`, `description`) и переводит пользователя в него.
- **Рабочая область пространства (`space-workspace.tsx`, `space-thread.tsx`, `space-roster.tsx`, `space-members.tsx`):**
  - Вторичная навигация пространства: `Треды`, `Файлы и ресурсы`, `Агенты и MCP`, `Участники`.
  - В `Треды`: слева/сверху список тредов пространства + кнопка `+ Новый тред` (скрыта для `viewer`).
  - Лента треда `SpaceThreadFeed`: использует иной визуальный макет, чем личный `Dialog` — все сообщения (и людей, и агентов) выровнены по левому краю, карточки людей показывают аватар с инициалами, имя и бейдж роли, карточки агентов — спираль/иконку агента, `@agentId` и `v{agentVersion}`, ход инструментов и `ArtifactCard`. Вывод модели и пользовательские тексты по-прежнему рендерятся безопасно без HTML-инъекций.
  - Композер треда: при вводе `@` открывает поповер со списком активных агентов из `SpaceRoster`; выбор добавляет `@agentId` и регистрирует `agent:<id>` в массиве `mentions` при отправке. Отправка без выбора агента отправляет `dialog.send` без `mentions`, не запуская LLM на сервере.
  - Для `spaceRole === "viewer"` поле ввода, drag-and-drop вложений, создание треда и кнопка `Рассмотреть` на карточке согласования в треде недоступны (показана плашка режима только чтения).

### 5. Совместный браузер `Files & Assets` и ролевой контроль (`src/main/space-files.ts`, `src/main/space-actions.ts`, `renderer/components/space-files.tsx`)

- `SpaceFiles` и `SpaceActions` принимают необязательный `spaceId?: string` во всех методах (`list`, `upload`, `downloadUrl`, `delete`, `attachPaths`, `open`, `save`) и передают `spaceId` в запросах `files.*` и событиях `AttachmentEvent` (чтобы загрузка в тред/пространство не смешивалась с вложениями личного диалога).
- `SpaceFilesPage` принимает `spaceId?: string` и `spaceRole?: "owner" | "editor" | "viewer"`:
  - При `spaceId === undefined` заголовок и поведение идентичны личному разделу `Файлы`.
  - В каждой строке файла отображается `f.author.user` (например, `Загрузил: Elena` или инициатор запуска агента) рядом с `f.author.agent`.
  - При `spaceRole === "viewer"` кнопки `Загрузить` и `Удалить` (а также подтверждение удаления) не отображаются; `Открыть` и `Сохранить` остаются доступными.

### 6. Окно согласования и контекст пространства (`src/main/approvals.ts`, `renderer/components/approval.tsx`, `src/shared/ui.ts`)

- `ApprovalView` (`kind: "server"`) дополняется опциональными полями `spaceName?: string`, `threadName?: string`, `initiatedBy?: string`.
- `ApprovalQueue.addServer` заполняет их из метаданных `approval.request` (с разрешением отображаемого имени пространства/треда из кэша метаданных main при наличии, или fallback на ID).
- `ApprovalScreen` выводит строки `Пространство`, `Тред` и `Инициатор` в `<dl>` над или рядом с `Инструмент`, `Агент` и `Область` только когда поля присутствуют — личные согласования визуально не меняются.
- Главный процесс проверяет право роли перед `approval.open` / `approval.decide` для запросов с `spaceId`: пользователь с ролью `viewer` не может открыть и отправить `approval.decision` по запросу пространства (сервер также проверяет право на своей стороне).

## Risks / Trade-offs

- **Рассинхронизация клиентской роли `spaceRole` и фактических прав на сервере** → Клиентский ролевой gate служит для UX (скрытие недоступных действий для `viewer`), а окончательная проверка выполняется `megabrain-cortex` и `megabrain-core`. При получении `403 forbidden` или события `space.member_role_changed` / `space.member_removed` клиент немедленно обновляет локальное состояние роли/подписок и показывает понятное уведомление.
- **Асинхронная готовность контрактов в `megabrain-core` и `megabrain-cortex`** → Все новые поля протокола (`spaceId`, `threadId`, `streamKey`, `author`, `mentions`, `initiatedBy`) обрабатываются в клиенте через безопасное извлечение `withExtensions` и отдельные Zod-схемы (`src/shared/spaces.ts`), что позволяет тестировать клиент против mock-шлюза и mock-cortex независимо от версии `@megabrain/contracts`.
- **Рост файла курсоров при большом количестве открытых тредов** → Хранение активных и недавних курсоров ограничивается лимитом (например, последние 200 `streamKey` по времени обновления с сохранением `"personal"` всегда).
- **Смешение вложений или ответов между личным диалогом и тредом при быстром переключении** → Вложения `AttachmentEvent` и события `dialog` в `UiEvent` маркируются по `streamKey` (`"personal"` по умолчанию), а редьюсер в renderer обновляет состояние только соответствующего потока.

## Migration Plan

- **Курсоры:** при первом запуске после обновления `MultiCursorStore` читает существующий файл курсора; если содержимое не является JSON-объектом карты курсоров, непустая строка автоматически сохраняется под ключом `"personal"` (обратная миграция без потери позиции личного потока).
- **Обратная совместимость UI:** при отсутствии доступных пространств или отключённой функции на стороне Cortex/Gateway личная секция работает полностью автономно как на этапе 1.
