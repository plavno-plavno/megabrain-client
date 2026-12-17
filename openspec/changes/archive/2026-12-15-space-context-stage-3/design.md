# Design

## Context

См. мотивацию и скоуп этапа 3 в [proposal.md](./proposal.md).
В `megabrain-client` уже работают:
- `SpaceWorkspace` (`renderer/components/space-workspace.tsx`) со вкладками `threads | files | roster | members`, `SpaceThreadView` (`space-thread.tsx`) и личный `Dialog` (`app.tsx`);
- правая 60% сплит-панель `FilePreviewPane` (`w-[60%]`, `markdown-preview.tsx`) для Markdown, кода, DOCX, постраничных PDF, растровых изображений и изолированного HTML `WebContentsView`;
- механизм окклюзии `usePagePreviewOcclude(open)` (`page-preview-occlusion.tsx`), уже применяемый в `workspace-search.tsx`, `space-members.tsx`, `spaces-nav.tsx` и `user-settings.tsx`;
- строгий IPC-контракт `MAIN_INVOKE` (`src/shared/ipc.ts`), проверяемый тестом `src/shared/architecture-doc.test.ts` на соответствие `docs/architecture.md`, и проверка 9 словарей `pnpm i18n:keys --check`.

## Goals / Non-Goals

**Goals:**
- Прогрессивное раскрытие без визуального шума и без ML-жаргона: в обычной переписке `<ContextBar>` занимает одну компактную строку над композером; управление составом и шарингом сосредоточено во вкладке «Контексты».
- Жёсткое соблюдение `AGENTS.md`: любой предпросмотр файла из карточки контекста или цитаты расшаренного контекста открывается строго в правой сплит-панели `FilePreviewPane` шириной `w-[60%]` без модалок.
- Корректная работа поверх HTML `WebContentsView`: `ShareContextDialog` (и диалог создания контекста, если оформлен как модал, либо inline-форма во вкладке) вызывает `usePagePreviewOcclude(open)`.
- Полная совместимость со строгой CSP (`style-src 'self'`, `script-src 'self'`), RTL (`ar`/`ur`) и 9 языками.

**Non-Goals:**
- Редактирование таблиц/XLSX-просмотрщик (этап 4).
- Кураторский UI и административный раздел `/contexts` (этап 5, живёт в `megabrain-cortex/admin`).
- Аудиоплеер (Post-MVP).

## Decisions

### 1. Контракт IPC и Gateway-мост (`src/shared/`, `src/main/`, `src/preload/`)
- **Выбор:** В `src/shared/context.ts` добавить Zod-схемы зеркально контракту `megabrain-core` (`NamedContextSummary`, `NamedContextDetail`, `ContextMember`, `ContextShareRecord`, `ActiveContextChip` и ответы WS `contexts.*`).
- В `src/shared/ipc.ts` добавить 9 строго валидируемых каналов в `MAIN_INVOKE`:
  - `contexts.list`: `[{ spaceId?, includeShared? }]`
  - `contexts.active`: `[{ spaceId?, threadId?, conversationId? }]`
  - `contexts.get`: `[{ contextId, spaceId? }]`
  - `contexts.create`: `[{ spaceId?, name, description?, members? }]`
  - `contexts.update`: `[{ contextId, spaceId?, name?, description?, archive? }]`
  - `contexts.addMembers`: `[{ contextId, spaceId?, members }]`
  - `contexts.removeMember`: `[{ contextId, spaceId?, refType, refScope, refId }]`
  - `contexts.share`: `[{ contextId, spaceId?, mode, targetType, targetId, expiresAt? }]`
  - `contexts.revokeShare`: `[{ contextId, shareId, spaceId? }]`
  А также расширить `space.readBlocks` опциональными полями `sourceScope?`, `versionId?`, `threadId?`, `conversationId?` для чтения блоков документа из расшаренного контекста.
- В `src/main/space-files.ts` расширить `SpaceFilesBridge` обработкой ответов `type.startsWith("contexts.")` по тому же requestId-паттерну, что и `files.*` / `context.blocks.result`.
- Обновить таблицу `### window.megabrain` в `docs/architecture.md` синхронно с `MAIN_INVOKE` (проверяется `src/shared/architecture-doc.test.ts`).

### 2. Компонент `<ContextBar>` (`renderer/components/context-bar.tsx`)
- **Выбор:** Разместить `<ContextBar>` непосредственно над строкой вложений / композером в `SpaceThreadView` (`space-thread.tsx`) и `Dialog` (`app.tsx`).
- **Поведение:**
  - При монтировании и смене `(spaceId, threadId, conversationId)` и при `online === true` вызывает `api().getActiveContexts(...)`.
  - Рендерит компактную горизонтальную полосу `flex flex-wrap items-center gap-1.5 text-xs` с префиксом «Контекст:»:
    - Базовые чипы (неудаляемые, спокойный нейтральный стиль):
      - Space-тред: «Тред» + название Space; адаптивно «Департамент» (только если `hasDepartmentContext === true`) и «Компания» (только если `hasCompanyContext === true`);
      - Личный чат: «Этот чат» + «Мои файлы» (плюс адаптивно «Департамент» / «Компания» при наличии).
    - Чипы подключённых/расшаренных именованных контекстов:
      - `mode === "snapshot"`: `<name> · снимок от DD.MM` (иконка `Camera`/`Archive`);
      - `mode === "live"`: `<name>` (с подсказкой `title` «Живая ссылка — обновления подтягиваются автоматически», иконка `Layers`).
      - Клик по чипу именованного контекста открывает компактный inline-список его источников (или переход во вкладку «Контексты» для Space-контекстов); клик по файлу в этом списке открывает `FilePreviewPane` (`w-[60%]`).
    - Кнопка `[+]` (`data-testid="context-bar-add"`) открывает `ShareContextDialog` в режиме «Подключить контекст в этот чат/тред» (если `canAttach` — в Space для `owner`/`editor`, в личном чате всегда).
  - При `online === false` или ошибке API показывает локальный базовый набор чипов без ошибок и без блокировки ввода.

### 3. Вкладка «Контексты» (`renderer/components/space-contexts.tsx` + `space-workspace.tsx`)
- **Выбор:** Добавить вкладку `"contexts"` в `SpaceTab = "threads" | "files" | "contexts" | "roster" | "members"` (`space-workspace.tsx`).
- **Компоновка (строго `AGENTS.md` — никаких модалок для превью файлов!):**
  - Внешний контейнер вкладки использует `flex h-full min-h-0`:
    - Левая основная область (`min-w-0 flex-1`): список собственных контекстов Space + секция «Доступные из других пространств», встроенная форма создания контекста, и панель деталей выбранного контекста (состав участников с кнопками `+ Добавить файл` / `+ Добавить тред` и `Убрать из контекста`, а для собственных контекстов — секция «Открыт доступ» с кнопками «Поделиться…» и «Отозвать доступ»).
    - Правая панель превью: при клике на любой файл-участник справа открывается `FilePreviewPane` (`w-[60%]`), сжимая левую часть до `40%` — ровно как в `SpaceFilesPage` и `SpaceThreadView`! Закрытие панели возвращает левую часть к полной ширине.
  - Для `spaceRole === "viewer"` все управляющие элементы мутации (создание, редактирование, добавление/удаление участников, шаринг, отзыв) не рендерятся.

### 4. Диалог шаринга `ShareContextDialog` (`renderer/components/share-context-dialog.tsx`)
- **Выбор:** Небольшой action-диалог выбора контекста/цели и режима (`live` / `snapshot`) — НЕ превью файла, поэтому оформляется аналогично `SpaceMembersPage` / `SpacesNav` с обязательным **`usePagePreviewOcclude(open)`**!
- **Режимы работы:**
  - `mode="share-out"` (из вкладки «Контексты» для выбранного `contextId`): выбор цели — Space из `api().listSpaces()`, опционально конкретный тред выбранного Space из `api().listThreads(targetSpaceId)`, либо свой личный чат (`targetType: "user"`).
  - `mode="attach-here"` (из кнопки `[+]` в `<ContextBar>`): цель уже зафиксирована текущим чатом/тредом; пользователь выбирает один из своих доступных именованных контекстов (из личного пространства или своих Space, где он `owner`/`editor`) и делится им в текущий чат/тред.
- **Переключатель режима:** две понятные карточки-радиокнопки без жаргона:
  - **«Живая ссылка» (`live`):** *«Новые и обновлённые файлы контекста будут появляться в целевом чате автоматически»*.
  - **«Снимок» (`snapshot`):** *«Зафиксировать текущий состав и версии файлов на момент передачи — дальнейшие правки не затронут копию»*.
- Строгий CSP: 0 inline-атрибутов `style="..."`, логические RTL-классы (`ms-*`, `me-*`, `ps-*`, `pe-*`, `text-start`).

### 5. Проброс `sourceScope` и `versionId` для превью цитат расшаренных файлов
- **Выбор:** В `FilePreviewPane` / `PdfPagesPreviewPane` / `ImagePreviewPane` и `PreviewTarget` добавить опциональные поля `sourceScope?: string` и `versionId?: string` (заполняемые при клике по цитате или файлу из входящего расшаренного контекста) и передавать их в `api().readSpaceBlocks({ path, spaceId, sourceScope, versionId, threadId, conversationId })`. Если `sourceScope` совпадает с текущим Space — работает обычный путь; если отличается — Space-сервис авторизует чтение `.derived/{path}.blocks.json` по активному `context_share`.

## Risks / Trade-offs

- **[Risk] Конфликт с `WebContentsView` при открытии `ShareContextDialog` поверх HTML-превью** → Обязательный вызов `usePagePreviewOcclude(open)` в `ShareContextDialog`, проверенный компонентным тестом.
- **[Risk] Расхождение `MAIN_INVOKE` и `docs/architecture.md` или пропущенные ключи i18n** → Прямая проверка `vitest src/shared/architecture-doc.test.ts` и `pnpm i18n:keys --check` включена в задачи и критерии приёмки.
- **[Risk] Появление ML-жаргона или inline `style="..."`** → Автоматическая проверка в unit/E2E тестах (отсутствие слов «вектор», «чанк», «RAG», «эмбеддинг» и 0 ошибок CSP в Electron Playwright).

## Migration Plan

1. Обновить `src/shared/context.ts`, `src/shared/ipc.ts`, `src/main/*`, `src/preload/preload.ts`, `renderer/lib/api.ts` и `docs/architecture.md`.
2. Реализовать `context-bar.tsx`, `space-contexts.tsx`, `share-context-dialog.tsx` и встроить их в `space-workspace.tsx`, `space-thread.tsx`, `app.tsx`.
3. Добавить переводы всех новых ключей в `keys.json` и 8 локалей (`en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`).
4. Проверить сборку Electron (`pnpm build`), `pnpm i18n:keys --check`, `typecheck`, `lint`, `test`, `test:int` и Electron Playwright E2E `space-context-stage3.e2e.ts`.
