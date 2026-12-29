# Proposal

## Why

Аудит дублирования кода показал, что в `megabrain-client` накопилось более `5 000 LOC` дублированного и зеркалируемого кода как между репозиториями, так и внутри самого клиента (аудит 2.1, 2.2): закрепление `@megabrain/contracts` на `v0.1.0` вынудило поддерживать ~`1 756 LOC` ручных копий схем в `src/shared/` и хак `withExtensions()`; движок `src/shared/docx-kit/` (~`2 211 LOC`) и табличный парсер + транслитерация `CYR_MAP` форкнуты относительно `megabrain-core` и уже расходятся; 6 панелей предпросмотра дублируют ~`450 LOC` разметки и клавиатурной логики (из-за чего `PageBuildPane` пропустил `usePagePreviewOccluded()`, а в `markdown-preview.tsx` и `page-build-pane.tsx` остались физические классы `border-l`, ломающие RTL); личный диалог в `app.tsx` и `space-thread.tsx` дублируют ~`400 LOC` в 10 подсистемах; 4 RPC-сервиса `main` дублируют корреляцию запросов и 5 классов ошибок (~`260 LOC`); ещё ~`300 LOC` дублируются в хелперах путей, `Intl`-форматтерах и `15+` обработчиках ошибок IPC, а в 22 тестовых файлах рендерера разбросано `109+` самописных моков `globalThis.megabrain`. Этап 3 переводит клиент на канонические общие пакеты и унифицированные внутренние модули без изменения внешнего поведения и при строгом сохранении инвариантов `AGENTS.md`, CSP, безопасности и 9-язычной i18n/RTL.

## What Changes

- **Переход на `@megabrain/contracts` `0.2.0` и `@megabrain/docx-kit` `0.2.0` (`package.json`, `src/shared/`, `src/main/tabular-preview.ts`, `src/main/space-actions.ts`, `renderer/components/docx-editor.tsx`):**
  - Обновить `@megabrain/contracts` с `0.1.0` до `0.2.0` и добавить `@megabrain/docx-kit` `0.2.0` через версионированный релизный/вендорированный `.tgz`-архив (без коммерческих пакетов `@tiptap-pro/*`).
  - Удалить ~`1 756 LOC` зеркалируемых схем в `src/shared/` (`context.ts`, `spaces.ts`, `space-files.ts`, `page-agent.ts`, `search.ts`, `docx.ts`, `quotas.ts`, `conversations.ts` — оставив лишь тонкие клиентские адаптеры и реэкспорты) и полностью удалить хак `withExtensions()` в пользу нативных схем `@megabrain/contracts` `0.2.0`.
  - Удалить форк `src/shared/docx-kit/` (~`2 211 LOC`), переведя все импорты `DocBlueprint`, `parseDocx`, `compileDocx`, тем и шаблонов на `@megabrain/docx-kit`.
  - Переиспользовать общий табличный парсер и единый транслитератор кириллицы (`slugify`) из общих пакетов, удалив дубли `CYR_MAP` в `src/main/space-actions.ts` и `renderer/components/docx-editor.tsx` и локальную копию разбора CSV/TSV/XLSX.
- **Единая оболочка 60% превью `PreviewPaneShell` и общие модули чата (`renderer/components/preview/preview-pane-shell.tsx`, `renderer/components/chat/`):**
  - Создать `renderer/components/preview/preview-pane-shell.tsx` и перевести на него все 6 панелей предпросмотра (`markdown-preview.tsx`, `pdf-pages-preview.tsx`, `image-preview.tsx`, `table-preview.tsx`, `docx-editor.tsx`, `page-build-pane.tsx`), убрав ~`450 LOC` дублирования и гарантируя в одном месте инвариант `AGENTS.md` (`w-[60%]`, 0 `role="dialog"`, 0 `fixed inset-0`), единую обработку `Escape` с `usePagePreviewOccluded()` (исправляя его отсутствие в `PageBuildPane`) и логический RTL-разделитель `border-s` (исправляя баги `border-l` в `markdown-preview.tsx` и `page-build-pane.tsx`).
  - Извлечь общие модули чата `renderer/components/chat/` (`use-chat-preview.ts`, `chat-feed-items.tsx`, `chat-composer-shell.tsx`, `chat-split-layout.tsx`), устранив ~`400 LOC` дублирования между личным `Dialog` в `renderer/components/app.tsx` и `renderer/components/space-thread.tsx` (включая 3 копии адаптера `ContextBar` `onOpenFile`).
- **Унификация `GatewayRpcChannel`, утилит путей/форматирования/ошибок IPC и тестового мока (`src/main/gateway/rpc-channel.ts`, `src/shared/paths.ts`, `renderer/lib/format.ts`, `renderer/lib/ipc-errors.ts`, `renderer/test-utils/mock-megabrain.ts`, `docs/architecture.md`):**
  - Извлечь `src/main/gateway/rpc-channel.ts` (`GatewayRpcChannel` и базовый `GatewayRpcError`), заменив 4 дублированных канала request/response (`SpaceFiles`, `SpacesService` с 3 внутренними копиями, `Conversations`, `WorkspaceSearch`) и 5 однотипных классов ошибок (~`260 LOC` экономии).
  - Извлечь `src/shared/paths.ts` (7 verbatim-хелперов путей и единый предикат `isPreviewablePath`, убирающий 3 локальные копии и дубли в `renderer/lib/utils.ts`).
  - Извлечь `renderer/lib/format.ts` (кэшированные `Intl.DateTimeFormat`/`Intl.NumberFormat` вместо 9 некэшированных вызовов, общие подписи ролей и стили статусов страниц) и `renderer/lib/ipc-errors.ts` (унификация `15+` веток маппинга IPC-ошибок с переводом на все 9 языков).
  - Создать строго типизированный `renderer/test-utils/mock-megabrain.ts`, заменив `109+` ad-hoc моков `globalThis.megabrain` в 22 тестовых файлах рендерера.
  - Обновить `docs/architecture.md` в соответствии с фактической структурой общих пакетов и модулей (контролируется `src/shared/architecture-doc.test.ts`).

## Что отложено на следующие этапы

- **Автоматическая публикация общих пакетов во внутренний npm-реестр (GitHub Packages / Verdaccio) вместо релизных `.tgz`:** на этапе 3 используется проверенный механизм версионированных `.tgz`-архивов `0.2.0` без изменения сетевой инфраструктуры CI; перенос в приватный npm-реестр может быть выполнен отдельной инфраструктурной задачей.
- **Объединение репозиториев в единый монорепозиторий:** три репозитория (`megabrain-core`, `megabrain-cortex`, `megabrain-client`) сохраняют независимые релизные циклы и синхронизируются через версионированные пакеты `0.2.0`.
- **Декомпозиция серверных модулей `megabrain-core` и `megabrain-cortex`:** выполняется в рамках соответствующих stage-3 changes в тех репозиториях (при этом `megabrain-client` зависит от публикации артефактов `@megabrain/contracts@0.2.0` и `@megabrain/docx-kit@0.2.0` из `megabrain-core`).

## Capabilities

### New Capabilities

- `client-module-commonization`: структурная унификация и переиспользование общих пакетов и модулей `megabrain-client` — переход на `@megabrain/contracts` `0.2.0` и `@megabrain/docx-kit` `0.2.0` с удалением зеркалируемых схем, `withExtensions()` и форка `docx-kit`, единая 60% оболочка `PreviewPaneShell` с гарантией `AGENTS.md`, `usePagePreviewOccluded()` и RTL `border-s`, общие модули чата `renderer/components/chat/`, унифицированный `GatewayRpcChannel`, общие утилиты `paths.ts`/`format.ts`/`ipc-errors.ts` и типизированный тестовый мок `mock-megabrain.ts`.

### Modified Capabilities

<!-- Контракты существующих спецификаций в `openspec/specs/` сохраняются без регрессий; структурная унификация и её проверяемые инварианты оформлены в новой capability `client-module-commonization`. -->

## Impact

- **Зависимости (`package.json`, `pnpm-lock.yaml`):** обновление `@megabrain/contracts` → `0.2.0`, добавление `@megabrain/docx-kit` → `0.2.0` (и общего табличного/slug-модуля из пакета `0.2.0`), удаление лишних прямых зависимостей, дублирующих зависимости `@megabrain/docx-kit`, при строгом отсутствии `@tiptap-pro/*`.
- **Удаляемый/сокращаемый код:** удаление `src/shared/docx-kit/` (~`2 211 LOC`), сокращение зеркалируемых схем `src/shared/` и удаление `withExtensions()` (~`1 756 LOC`), сокращение дублирования в 6 панелях превью (~`450 LOC`), чатах (~`400 LOC`), RPC-каналах (~`260 LOC`) и утилитах (~`300 LOC`).
- **Новые модули:** `renderer/components/preview/preview-pane-shell.tsx`, `renderer/components/chat/{use-chat-preview.ts,chat-feed-items.tsx,chat-composer-shell.tsx,chat-split-layout.tsx}`, `src/main/gateway/rpc-channel.ts`, `src/shared/paths.ts`, `renderer/lib/format.ts`, `renderer/lib/ipc-errors.ts`, `renderer/test-utils/mock-megabrain.ts`.
- **Документация и инварианты:** актуализация `docs/architecture.md` (`src/shared/architecture-doc.test.ts`), неизменность `src/main/csp.ts` и `src/preload/page-preview-preload.ts`, 100% покрытие всех 9 языков + RTL (`pnpm i18n:keys --check`), 0 `[role="dialog"]`/`fixed inset-0` для превью, 0 inline `style="..."`.
- **Межрепозиторная зависимость:** требует предварительно собранных и опубликованных релизных/вендорированных архивов `@megabrain/contracts@0.2.0` и `@megabrain/docx-kit@0.2.0` из `megabrain-core` (Этап 3 в `megabrain-core`).
