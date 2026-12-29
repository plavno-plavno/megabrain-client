# Design

## Context

Мотивация и объём структурной унификации описаны в [proposal.md](proposal.md); наблюдаемые требования зафиксированы в спецификации [client-module-commonization](specs/client-module-commonization/spec.md).

Текущая структура дублирования в `megabrain-client` (аудит 2.1, 2.2):
- **Межрепозиторные форки (~`3 967 LOC` + табличный парсер и `CYR_MAP`):**
  - `package.json` закреплён на `@megabrain/contracts` `v0.1.0` (`megabrain-contracts-0.1.0.tgz`), из-за чего в `src/shared/` продублированы 8 файлов схем (`context.ts` 403L, `spaces.ts` 307L, `space-files.ts` 289L с функцией `withExtensions()`, `page-agent.ts` 291L, `search.ts` 173L, `docx.ts` 146L, `quotas.ts` 100L, `conversations.ts` 48L — ~`1 756 LOC`).
  - `src/shared/docx-kit/` (`2 211 LOC`) является форком `megabrain-core/packages/docx-kit/src/` (35 пересекающихся экспортов с уже наметившимися расхождениями).
  - `src/main/tabular-preview.ts` (`216 LOC`) дублирует разбор CSV/TSV/XLSX из `megabrain-core/packages/space/src/tabular.ts`; таблица транслитерации кириллицы `CYR_MAP` продублирована в `src/main/space-actions.ts` (`toSafeDocxSlug`) и `renderer/components/docx-editor.tsx`.
- **Панели предпросмотра (~`450 LOC`):** 6 панелей (`markdown-preview.tsx`, `pdf-pages-preview.tsx`, `image-preview.tsx`, `table-preview.tsx`, `docx-editor.tsx`, `page-build-pane.tsx`) дублируют каркас `<aside className="... w-[60%] ...">`, шапку, кнопку закрытия и слушатель `Escape`. В результате `PageBuildPane` пропустил `usePagePreviewOccluded()`, а в `markdown-preview.tsx:758` и `page-build-pane.tsx:57` остались физические `border-l` вместо логического `border-s` (баг RTL).
- **Чаты (~`400 LOC`):** личный `Dialog` (`renderer/components/app.tsx:1110-1630`) и `SpaceThreadView` (`renderer/components/space-thread.tsx:116-1325`) дублируют 10 подсистем (управление активным превью, адаптеры `ContextBar.onOpenFile` [3×], рендер ленты элементов, обёртку композера, сплит-раскладку с 60% панелью).
- **RPC-каналы и ошибки `main` (~`260 LOC`):** `SpaceFiles`, `SpacesService` (3 внутренних копии!), `Conversations` и `WorkspaceSearch` дублируют корреляцию `Map<requestId, { resolve, reject, timer }>` и 5 однотипных классов ошибок (`SpaceFilesError`, `SpacesError`, `ConversationsError`, `WorkspaceSearchError`, `CortexError`).
- **Общие утилиты и тестовые моки (~`300 LOC` + 109 моков):** 7 verbatim-хелперов путей дублированы между `src/shared/space-files.ts` и `renderer/lib/utils.ts`, `isPreviewablePath` — 3×, подписи ролей — 3×, цвета статусов страниц — 3×, некэшированные `Intl` — 9×, `switch`-блоки ошибок IPC — 15+, ad-hoc моки `globalThis.megabrain` — `109+` в 22 тестовых файлах.

Неизменные инварианты клиента:
- **AGENTS.md 60% сплит-превью:** все превью рендерятся строго в правой панели `w-[60%]` без `role="dialog"`, `fixed inset-0` и попапов; закрытие восстанавливает левую панель на полную ширину.
- **Строгая CSP (`src/main/csp.ts`, `style-src 'self'`):** ноль inline `style="..."`, ноль `@tiptap-pro/*`, `src/main/csp.ts` и `src/preload/page-preview-preload.ts` неизменны.
- **9 языков + RTL + безопасность:** `pnpm i18n:keys --check`, логический `border-s`/`ms-*`/`ps-*`, ноль ML-жаргона, сессионный токен не покидает `main`, `docs/architecture.md` синхронизирован (`architecture-doc.test.ts`).

## Goals / Non-Goals

**Goals:**
- Перейти на единый источник истины `@megabrain/contracts` `0.2.0` и `@megabrain/docx-kit` `0.2.0` (плюс общий табличный парсер и slugifier), удалив ~`3 967 LOC` локальных форков/зеркал и хак `withExtensions()`.
- Централизовать инварианты 60% сплит-превью, `usePagePreviewOccluded()`, `Escape` и RTL `border-s` в одном компоненте `PreviewPaneShell` для всех 6 панелей предпросмотра.
- Устранить дублирование между личным чатом и тредом Space через `renderer/components/chat/`.
- Унифицировать 4 RPC-канала `main` в `GatewayRpcChannel`, собрать общие утилиты в `src/shared/paths.ts`, `renderer/lib/format.ts`, `renderer/lib/ipc-errors.ts` и перевести 22 тестовых файла рендерера на типизированный `renderer/test-utils/mock-megabrain.ts`.

**Non-Goals:**
- Изменение пользовательского поведения, внешнего вида или сетевых/IPC протоколов (чистая структурная унификация с сохранением 100% функционального паритета и исправлением 2 локальных багов `PageBuildPane` + `border-l`).
- Публикация пакетов в приватный npm-реестр вместо `.tgz` (отложено).
- Перенос оптимизаций этапов 1 и 2 (они уже реализованы на этапах 1–2 и сохраняются при рефакторинге).

## Decisions

### 1. Миграция на `@megabrain/contracts@0.2.0` и `@megabrain/docx-kit@0.2.0`

- **Поставка пакетов (`package.json`):**
  - Обновить `@megabrain/contracts` на релизный/вендорированный архив `0.2.0` (содержащий полные схемы `context`, `spaces`, `space-files`, `page-agent`, `search`, `docx`, `quotas`, `conversations`, `tabular` и общий `slugify`/транслитератор, а также расширенные `ServerMessage`/`StreamEvent` с нативными полями `citations`, `artifact.page`, `artifact.doc`, `streamKey`, `spaceId`, `threadId`, `author`, `reason`, `seq`, `ts`).
  - Добавить `@megabrain/docx-kit` `0.2.0` (pure-MIT ESM без Node-специфичных зависимостей в shared-точке входа, чтобы renderer мог безопасно импортировать только типы/схемы/константы без `jszip`/`docx` в клиентском бандле!).
  - Проверить tree-shaking бандлера Next.js/webpack (`renderer/out/`), чтобы импорт схем из `@megabrain/docx-kit` или `@megabrain/contracts` не раздувал стартовый бандл рендерера (сохраняя целевую экономию этапа 2).
- **Удаление локальных зеркал и `withExtensions()`:**
  - Полностью удалить каталог `src/shared/docx-kit/` (~`2 211 LOC`).
  - Заменить зеркалируемые схемы в `src/shared/{context,spaces,space-files,page-agent,search,docx,quotas,conversations}.ts` на прямые реэкспорты из `@megabrain/contracts` (оставляя только клиент-специфичные IPC-типы и константы, не принадлежащие серверному контракту, если таковые есть).
  - В `src/main/gateway/connection.ts` удалить все вызовы `withExtensions(...)` и лишние ручные ветки `ThreadMessageEvent`/`PageProgressEvent`/`QuotaExceededEvent`, используя напрямую объединённый `ServerMessage` из `@megabrain/contracts@0.2.0`.
- **Общий табличный парсер и slugifier:**
  - В `src/main/tabular-preview.ts` (и обработчике `internal.parseTabular` в `ExecutorHost`) делегировать разбор CSV/TSV/XLSX общему модулю из `@megabrain/contracts/tabular` (или `@megabrain/tabular` из поставки `0.2.0`), сохранив лимиты превью `10 МБ` и `500 строк на лист`.
  - В `src/main/space-actions.ts` (`toSafeDocxSlug`) и `renderer/components/docx-editor.tsx` заменить локальные `CYR_MAP` на импорт общего `slugifyCyrillic` / `toSafeSlug` из `@megabrain/contracts`.

**Альтернативы:**
- Использовать относительные `file:../megabrain-core/packages/...` пути в `package.json` — **отвергнуто**: ломает автономную сборку и CI `megabrain-client` в отдельном репозитории; версионированный `.tgz` `0.2.0` гарантирует воспроизводимость `pnpm install --frozen-lockfile`.

### 2. Единая оболочка `<PreviewPaneShell>` и модули чата `renderer/components/chat/`

- **`renderer/components/preview/preview-pane-shell.tsx`:**
  - Единый компонент-обёртка `<PreviewPaneShell>` принимает:
    - `testId?: string` (по умолчанию `"file-preview-pane"`, для `PageBuildPane` — `"page-build-pane"` с `data-preview-kind`),
    - `ariaLabel: string`, `previewKind: "markdown" | "code" | "html" | "pdf" | "image" | "table" | "docx" | "page-build"`,
    - `onClose: () => void`, `closeGuard?: () => boolean` (для встроенной защиты несохранённых правок в `DocxEditorPane`/`CodeEditor` без `window.confirm`),
    - `header: ReactNode`, `banner?: ReactNode`, `footer?: ReactNode`, `children: ReactNode`, опциональные `dataAttributes`.
  - Гарантирует в **одном месте**:
    1. Корневой `<aside className="flex h-full min-h-0 w-[60%] min-w-0 shrink-0 flex-col border-s border-border bg-card">` (жёстко `w-[60%]`, логический RTL `border-s`, 0 физических `border-l`, 0 `role="dialog"`, 0 `fixed inset-0`, 0 inline `style="..."`).
    2. Единый обработчик `keydown` (`Escape`) с обязательной проверкой `!e.defaultPrevented && !occluded` через `usePagePreviewOccluded()` — автоматически устраняет баг `PageBuildPane`!
  - Все 6 панелей (`markdown-preview.tsx`, `pdf-pages-preview.tsx`, `image-preview.tsx`, `table-preview.tsx`, `docx-editor.tsx`, `page-build-pane.tsx`) переводятся на `<PreviewPaneShell>`.
- **`renderer/components/chat/`:**
  - `use-chat-preview.ts`: единый хук состояния открытого превью (файл, цитата, `DbCitationNotice`, `PageBuildPane`, единый адаптер `openFile` / `openCitation` / `onContextBarOpenFile` вместо 3 копий).
  - `chat-feed-items.tsx`: общий рендерер виртуализированной ленты элементов диалога (сообщения, `ToolActivity`, `ArtifactCard`, `PageProgressCard`, `QuotaExceededBanner`, цитаты и `MessageRow` в `React.memo`).
  - `chat-composer-shell.tsx`: изолированный `<ChatComposer>` с `<ContextBar>`, вложениями, drag-and-drop и блокировкой при `quotaBlockedBy` (сохраняя изоляцию рендеров из этапа 2).
  - `chat-split-layout.tsx`: общая горизонтальная сплит-раскладка (`flex h-full min-h-0`, `rtl:flex-row-reverse` при необходимости) «левый чат (`min-w-0 flex-1`) + правый `<FilePreviewPane>` (`w-[60%]`)», гарантирующая восстановление левой панели на 100% ширины при закрытии превью.
  - Личный `Dialog` в `renderer/components/app.tsx` и `SpaceThreadView` в `renderer/components/space-thread.tsx` компонуются из этих 4 модулей, отличаясь только спецификой личного диалога vs треда Space (ростер, `@упоминания`, `Top-2 Watermark`, роль `viewer`).

**Альтернативы:**
- Оставить 6 панелей независимыми и просто поправить 2 строчки `border-l` и `usePagePreviewOccluded()` — **отвергнуто**: оставляет ~450 LOC дублирования и риск повторного появления RTL/окклюзионных регрессий при добавлении новых типов превью.

### 3. `GatewayRpcChannel`, утилиты и типизированный тестовый мок

- **`src/main/gateway/rpc-channel.ts`:**
  - Базовый класс `GatewayRpcError extends Error { constructor(readonly code: string, message: string) }` — `SpaceFilesError`, `SpacesError`, `ConversationsError` и `WorkspaceSearchError` становятся тонкими подклассами (или алиасами с сохранением `instanceof` и `error.name` для 100% обратной совместимости с существующим кодом и тестами).
  - Обобщённый `GatewayRpcChannel<TError extends GatewayRpcError>`:
    - управляет `pending: Map<string, PendingEntry>`, `requestId = randomUUID()`, таймаутом `timeoutMs` (с `.unref?.()`), проверкой отправки `send(payload)` (`offline`), маршрутизацией ответов `handleReply(raw)` по схеме Zod / дискриминанту `type` и обработкой `{ type: "error", ref, code, message }`, а также `failAll(code, message)` при разрыве соединения.
  - Перевести `SpaceFiles` (`src/main/space-files.ts`), `SpacesService` (`src/main/spaces.ts`, устранив 3 внутренних копии корреляции), `Conversations` (`src/main/conversations.ts`) и `WorkspaceSearch` (`src/main/search.ts`) на `GatewayRpcChannel`.
- **`src/shared/paths.ts`:**
  - Единый модуль для `main` и `renderer`: `fileName`, `isTextPreviewablePath`, `isMarkdownPath`, `isHtmlPath`, `isDocxPath`, `isPdfPath`, `isImagePath`, `isTabularPath`, `isPreviewablePath` (объединяет все встроенные форматы без 3 разрозненных копий), `inferSearchFileSection`.
  - `renderer/lib/utils.ts` реэкспортирует хелперы из `src/shared/paths.ts`, полностью исключая дублирование регулярных выражений.
- **`renderer/lib/format.ts`:**
  - LRU/Map-кэш `Intl.DateTimeFormat` и `Intl.NumberFormat` по ключу `${locale}:${optionsKey}` (устраняет 9 некэшированных `new Intl.*` в рендере);
  - единые `roleLabel(role, t)` (3× дубля) и `pageStatusTone(status)` / `formatBytes(bytes, locale)` (3× дубля).
- **`renderer/lib/ipc-errors.ts`:**
  - Единый словарь/функция `formatIpcError(code: string, t: T, context?: "preview" | "html" | "docx" | "upload" | "space" | "context"): string`, объединяющая `15+` разбросанных `if`/`switch`-блоков по кодам `too_large`, `unsupported`, `conflict`, `forbidden`, `not_found`, `offline`, `timeout`, `invalid_docx`, `integrity_mismatch`, `quota_exceeded` с полным покрытием ключей в 9 словарях (`pnpm i18n:keys --check`).
- **`renderer/test-utils/mock-megabrain.ts`:**
  - Строго типизированная фабрика `createMockMegabrain(overrides?: Partial<MegabrainApi>): MegabrainApi` и хелпер `installMockMegabrain(overrides?)` (автоматическая очистка `afterEach` / сброс `vi.fn()`), привязанные к фактическому типу `typeof window.megabrain` из `renderer/lib/api.ts`.
  - Постепенно перевести все 22 тестовых файла рендерера со 109+ ручных присваиваний `globalThis.megabrain` на `installMockMegabrain`, гарантируя компиляционную проверку при изменении IPC API.
- **Синхронизация `docs/architecture.md`:**
  - Обновить описание общих пакетов (`@megabrain/contracts@0.2.0`, `@megabrain/docx-kit@0.2.0`), структуры процессов и модулей без изменения контракта таблицы `### window.megabrain` (проверяется `src/shared/architecture-doc.test.ts`).

**Альтернативы:**
- Оставить ad-hoc моки в тестах нетронутыми — **отвергнуто**: любая правка `api.ts` или добавление опционального метода приводит к рассинхронизации 22 файлов тестов и пропускам в `typecheck`.

## Risks / Trade-offs

- **[Утечка Node-зависимостей `@megabrain/docx-kit` (`jszip`, `docx`) в renderer-бандл при неосторожном импорте]** → Митигация: импортировать в `renderer/` только чистые типы/схемы (или отдельный subpath `@megabrain/docx-kit/schema`), а парсинг/компиляцию оставить исключительно в `ExecutorHost` (`src/executor/`); проверять размер стартового бандла в CI (`pnpm build:renderer`).
- **[Скрытые отличия между старым `src/shared/docx-kit/` и `@megabrain/docx-kit@0.2.0`]** → Митигация: прогнать существующий полный набор unit/integration/E2E тестов `docx-editor` (lossless round-trip всех 12 блоков, импорт с `warnings[]`, ZIP-бомбы, санитизация ссылок/изображений) против `@megabrain/docx-kit@0.2.0` до удаления локального форка.
- **[Регрессия UX при объединении личного `Dialog` и `SpaceThreadView` в `renderer/components/chat/`]** → Митигация: сохранить тонкие контейнерные обёртки для специфичных возможностей (`@упоминания`, `Top-2 Watermark`, ростер, `viewer`-режим) и прогнать все существующие компонентные и Playwright E2E-тесты (`space-thread`, `docx-editor`, `workspace-search`, `space-context-stage*`).
- **[Потеря `instanceof SpaceFilesError` / `SpacesError` при унификации ошибок `GatewayRpcChannel`]** → Митигация: сохранить именованные подклассы, наследующие `GatewayRpcError`, чтобы существующие проверки `instanceof` и `error.code` работали без изменений.
- **[Нарушение порядка слияния с `megabrain-core`]** → Митигация: чёткий порядок в Migration Plan — клиентский этап 3 стартует только после сборки и верификации артефактов `@megabrain/contracts@0.2.0` и `@megabrain/docx-kit@0.2.0` из `megabrain-core`.

## Migration Plan

1. **Предусловие:** получить верифицированные релизные/вендорированные `.tgz`-архивы `@megabrain/contracts@0.2.0` и `@megabrain/docx-kit@0.2.0` из `megabrain-core` (Этап 3 `megabrain-core`).
2. **Шаг 1 (Пакеты и удаление форков):** обновить `package.json` / `pnpm-lock.yaml`, перевести `src/shared/` и `connection.ts` на `@megabrain/contracts@0.2.0` (удалив `withExtensions()`), перевести DOCX на `@megabrain/docx-kit@0.2.0` (удалив `src/shared/docx-kit/`), перевести табличный парсер и slugifier на общие экспорты. Прогнать `pnpm check && pnpm test:int`.
3. **Шаг 2 (Превью и чат):** внедрить `PreviewPaneShell` для всех 6 панелей (исправив `PageBuildPane` и `border-l` → `border-s`), затем извлечь `renderer/components/chat/` и перевести `app.tsx` и `space-thread.tsx`. Прогнать все компонентные и i18n-тесты.
4. **Шаг 3 (RPC, утилиты, тестовый мок, доки):** внедрить `GatewayRpcChannel`, `src/shared/paths.ts`, `renderer/lib/format.ts`, `renderer/lib/ipc-errors.ts`, `renderer/test-utils/mock-megabrain.ts` (мигрировать 22 тестовых файла) и обновить `docs/architecture.md`.
5. **Откат:** каждый из 3 шагов оформляется независимым набором коммитов; при проблемах с пакетом `0.2.0` возможен откат до коммита до шага 1 без изменения пользовательских данных на диске.
