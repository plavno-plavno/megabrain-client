# Proposal

## Why

На этапах 1 и 2 (`space-context-stage-1`, `space-context-stage-2`) десктоп-клиент `megabrain-client` получил бейджи статуса индексации, кликабельные цитаты и встроенный 60%-сплит предпросмотр PDF и изображений с подсветкой якорей. Однако пользователь всё ещё не видит, какие контексты знаний подключены к текущему чату или треду Space, не может собрать тематическую подборку файлов/тредов в именованный контекст и поделиться ею в другой чат или Space одним действием.

Этап 3 (`space-context-stage-3`, концепт `megabrain-context-concept.md` §§6, 10, 11, 12) реализует в `megabrain-client` уровень 1 и уровень 2 прогрессивного раскрытия UX — компактную строку `<ContextBar>` над композером в личном диалоге и треде Space, вкладку «Контексты» в `SpaceWorkspace` и диалог шаринга (`live`/`snapshot`) с соблюдением `usePagePreviewOcclude`, строгого правила 60% сплит-превью файлов из `AGENTS.md`, строгой CSP (`style-src 'self'`), 9-язычной локализации + RTL и отсутствия ML-жаргона.

## What Changes

- **Компактная строка `<ContextBar>` над композером (`Dialog` и `SpaceThreadView`):** отображение активных уровней контекста (`[Тред]`, `[Название Space]`, адаптивно `[Департамент]` только при наличии опубликованного контекста отдела, `[Компания]` при наличии корпоративных источников, либо `[Этот чат]` / `[Мои файлы]` в личном диалоге) и прикреплённых/расшаренных именованных контекстов (с пометкой «живая» или «снимок от DD.MM»), а также кнопка `[+]` для быстрого подключения/шаринга контекста.
- **Вкладка «Контексты» в `SpaceWorkspace` (`space-workspace.tsx` + `space-contexts.tsx`):** раздел рядом с `Треды | Файлы | Агенты и MCP | Участники` со списком собственных именованных контекстов Space и входящих расшаренных контекстов из других пространств; создание нового контекста, просмотр/редактирование состава (добавление файлов и тредов Space, удаление ссылки без удаления самого файла), клик по файлу-участнику открывает его строго в правой 60% сплит-панели `FilePreviewPane` (`w-[60%]`, без модалок), просмотр и мгновенный отзыв активных шарингов. Для роли `viewer` — режим только чтения.
- **Диалог шаринга / подключения контекста (`ShareContextDialog`):** выбор целевого пространства/треда/личного чата, выбор режима «Живая ссылка» (`live`) или «Снимок» (`snapshot`), опциональный срок действия и обязательный вызов `usePagePreviewOcclude(open)` для корректного скрытия нативного `WebContentsView` HTML-превью под модалкой.
- **Открытие цитат расшаренных документов в 60% сплит-превью:** передача `sourceScope?`/`versionId?`/`threadId?`/`conversationId?` в `space.readBlocks` / `context.blocks`, чтобы клик по цитате из расшаренного контекста открывал документ в `FilePreviewPane` (`w-[60%]`).
- **IPC, Main/Gateway-мост, локализация и документация:** 9 новых валидируемых IPC-каналов `contexts.{list,active,get,create,update,addMembers,removeMember,share,revokeShare}` в `src/shared/ipc.ts`, `preload.ts`, `renderer/lib/api.ts`, `src/main/space-files.ts`, `src/main/index.ts`; отражение всех каналов в `docs/architecture.md`; переводы всех пользовательских строк на 9 языков (RU + 8 словарей `en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`) с RTL-классами и нулём ML-жаргона.

### Отложено на следующие этапы

- **Этап 4:** табличный просмотрщик XLSX/CSV в `FilePreviewPane` (`w-[60%]`) с вкладками листов и подсветкой строк `anchor.kind === "table"`, отображение источников таблиц и каталога БД.
- **Этап 5:** бейдж и фильтр кураторских контекстов `Verified` / `expires_at` из Cortex Admin Console `/contexts`, детальный просмотр дерева департаментов.
- **Отложено (Post-MVP — Аудио / видео ASR):** `AudioPreviewPane` со стримингом через кастомную main-схему (`Range`) под CSP `media-src 'self'` и цитаты по таймкоду.

## Capabilities

### New Capabilities

### Modified Capabilities
- `space-context-ui`: Добавление `<ContextBar>` над композером в личном чате и треде Space, вкладки «Контексты» в `SpaceWorkspace`, диалога шаринга `live`/`snapshot` с `usePagePreviewOcclude(open)`, поддержки превью цитат из расшаренных контекстов в 60%-сплит панели `FilePreviewPane`, новых IPC-каналов в `docs/architecture.md` и переводов на 9 языков + RTL.

## Impact

- **`src/shared/`:** расширение `context.ts` (Zod-схемы именованных контекстов, участников, шарингов, активных чипов и WS-ответов `contexts.*`) и `ipc.ts` (`MAIN_INVOKE` для `contexts.*` и опциональные поля `space.readBlocks`).
- **`src/main/` и `src/preload/`:** обработчики `contexts.*` в `space-files.ts`, `space-actions.ts`, `index.ts` и типизированный мост `preload.ts` / `renderer/lib/api.ts`.
- **`renderer/components/`:** новые `context-bar.tsx`, `space-contexts.tsx`, `share-context-dialog.tsx`; интеграция в `space-workspace.tsx`, `space-thread.tsx` и `app.tsx`.
- **Локализация и документация:** `renderer/lib/i18n/{keys,en,de,es,sv,fi,pl,ar,ur}.json` и `docs/architecture.md`.
- **Тесты:** модульные тесты IPC/схем, компонентные тесты `<ContextBar>`, `SpaceContextsPage` и `ShareContextDialog` (`vitest` + Testing Library) и реальный Electron Playwright E2E `test/e2e/space-context-stage3.e2e.ts`.
