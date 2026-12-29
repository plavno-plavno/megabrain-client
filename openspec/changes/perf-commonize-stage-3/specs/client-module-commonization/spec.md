# Spec Delta

## Purpose

Определяет требования структурной унификации `megabrain-client`: переход на канонические пакеты `@megabrain/contracts` `0.2.0` и `@megabrain/docx-kit` `0.2.0` без локальных форков, единая оболочка 60% сплит-превью `PreviewPaneShell` с гарантией `AGENTS.md`/RTL/окклюзии, общие модули чата, унифицированный `GatewayRpcChannel`, утилиты путей/форматирования/ошибок IPC и типизированный тестовый мок.

## ADDED Requirements

### Requirement: Переход на @megabrain/contracts 0.2.0 и @megabrain/docx-kit 0.2.0 без локальных форков
Клиент SHALL использовать пакеты `@megabrain/contracts` `0.2.0` и `@megabrain/docx-kit` `0.2.0` (и общие модули табличного разбора и кириллического slugifier) вместо зеркалируемых схем `src/shared/`, хака `withExtensions()` и локального форка `src/shared/docx-kit/`, сохраняя строгую валидацию протокола, защиту от ZIP-бомб и 0 нарушений CSP (концепт megabrain2 4.4, 4.5; аудит 2.1).

#### Scenario: Разбор сообщений шлюза и расширений напрямую схемами @megabrain/contracts 0.2.0
- **WHEN** главный процесс принимает кадры `assistant.message` с `citations[]`, `tool.finished` с `artifact.page`/`artifact.doc`, `thread.message`, `page.progress`, `quota.exceeded` и ответы `contexts.*`
- **THEN** сообщения валидируются напрямую схемами `@megabrain/contracts` `0.2.0` без вызова локального хака `withExtensions()` и без локальных копий схем в `src/shared/`

#### Scenario: Разбор и компиляция DOCX через @megabrain/docx-kit 0.2.0 без локального каталога src/shared/docx-kit
- **WHEN** `ExecutorHost` выполняет `readDocx`, `writeDocx` и `createDocx`
- **THEN** используется пакет `@megabrain/docx-kit` `0.2.0`, локальный каталог `src/shared/docx-kit/` отсутствует в репозитории, а lossless round-trip и защита от ZIP-бомб сохраняют полный паритет

#### Scenario: Переиспользование общего табличного парсера и кириллического slugifier
- **WHEN** клиент разбирает `.xlsx`/`.csv`/`.tsv` для `TablePreviewPane` или формирует имя нового документа «Отчёт Q4 Продажи.docx»
- **THEN** используются общие экспорты табличного парсера и slugifier из пакетов `0.2.0` без локальных дублей `CYR_MAP` в `space-actions.ts` и `docx-editor.tsx`

### Requirement: Единая оболочка 60% превью PreviewPaneShell и общие модули чата
Все 6 панелей предпросмотра SHALL строиться поверх единой оболочки `PreviewPaneShell` с гарантированными `w-[60%]`, `usePagePreviewOccluded()`, `Escape` и логическим RTL `border-s` без модалок и inline-стилей; личный `Dialog` и `SpaceThreadView` SHALL переиспользовать `renderer/components/chat/` (`use-chat-preview`, `chat-feed-items`, `chat-composer-shell`, `chat-split-layout`) (концепт megabrain2 4.1, 4.4; аудит 2.2; AGENTS.md).

#### Scenario: Единая оболочка PreviewPaneShell гарантирует w-[60%], RTL border-s и 0 модалок для всех 6 панелей
- **WHEN** по очереди открываются все 6 видов предпросмотра (Markdown/код, PDF, изображение, таблица, DOCX и `PageBuildPane`) в LTR и RTL (`ar`/`ur`) локалях
- **THEN** каждая панель рендерится внутри `PreviewPaneShell` шириной `w-[60%]` с логическим классом `border-s` (0 физических `border-l`), 0 `[role="dialog"]`/`fixed inset-0` и 0 inline `style="..."`, а закрытие восстанавливает левую панель на полную ширину

#### Scenario: PageBuildPane корректно игнорирует Escape при активной окклюзии модального оверлея
- **WHEN** открыта панель сборки `PageBuildPane` и поверх неё открыта палитра поиска `Cmd/Ctrl+K` или модальный диалог (`usePagePreviewOccluded() === true`), и пользователь нажимает `Escape`
- **THEN** закрывается только верхний оверлей, а `PageBuildPane` остаётся открытой

#### Scenario: Общие модули renderer/components/chat/ обеспечивают идентичное поведение личного чата и треда Space
- **WHEN** пользователь отправляет сообщение, прикладывает файл, открывает цитату или файл из `<ContextBar>` в личном диалоге и в треде Space
- **THEN** оба экрана используют общие `use-chat-preview.ts`, `chat-feed-items.tsx`, `chat-composer-shell.tsx` и `chat-split-layout.tsx`, открывая превью справа шириной `w-[60%]` без потери состояния композера

#### Scenario: Сохранение полноты локализации на 9 языках и отсутствия ML-жаргона после рефакторинга чата и превью
- **WHEN** запускаются `pnpm i18n:keys --check` и компонентные тесты чата и 6 панелей превью в локалях `ru`, `en`, `ar`, `ur`
- **THEN** отсутствуют потерянные ключи переводов, непереведённые строки и ML-термины в интерфейсе

### Requirement: Унификация GatewayRpcChannel, утилит путей/форматирования/ошибок IPC и тестового мока
Клиент SHALL заменить 4 дублированных RPC-канала и 5 классов ошибок единым `GatewayRpcChannel`, вынести общие утилиты в `src/shared/paths.ts`, `renderer/lib/format.ts` (с кэшированными `Intl`-форматтерами) и `renderer/lib/ipc-errors.ts`, перевести тесты на типизированный `renderer/test-utils/mock-megabrain.ts` и держать `docs/architecture.md` синхронным (концепт megabrain2 4.5; аудит 2.2).

#### Scenario: Единый GatewayRpcChannel обслуживает файлы, пространства, диалоги и поиск с таймаутами и отменой
- **WHEN** `SpaceFiles`, `SpacesService`, `Conversations` и `WorkspaceSearch` выполняют коррелированные запросы через `GatewayRpcChannel` при обрыве соединения или таймауте
- **THEN** каждый канал корректно сопоставляет `requestId`, отклоняет висящие запросы типизированной ошибкой с `code` при `disconnect`/`timeout` и не оставляет утечек таймеров

#### Scenario: Единые пути src/shared/paths.ts, кэшированные Intl-форматтеры и маппинг ошибок IPC
- **WHEN** renderer и main проверяют типы файлов через `isPreviewablePath`/хелперы `src/shared/paths.ts`, форматируют даты/числа/роли через `renderer/lib/format.ts` или отображают коды ошибок через `renderer/lib/ipc-errors.ts`
- **THEN** правила определения типов файлов идентичны в main и renderer, `Intl.DateTimeFormat`/`Intl.NumberFormat` переиспользуются из кэша по локали, а все коды ошибок переводятся на 9 языков единообразно

#### Scenario: Типизированный тестовый мок mock-megabrain.ts и синхронность docs/architecture.md
- **WHEN** запускаются `pnpm typecheck`, `pnpm test` и `vitest src/shared/architecture-doc.test.ts` после миграции 22 тестовых файлов рендерера на `renderer/test-utils/mock-megabrain.ts`
- **THEN** все тесты типизированы по фактическому API `window.megabrain` без дрейфа моков, а `docs/architecture.md` полностью соответствует `src/preload/preload.ts` и структуре процессов
