# Tasks

## 1. Общие схемы, IPC-мост и документация архитектуры

- [x] 1.1 Расширить `src/shared/context.ts` (Zod-схемы именованных контекстов, участников, шарингов, снимков, `ActiveContextChip`, WS-ответов `contexts.*`) и `src/shared/ipc.ts` (9 валидируемых каналов `contexts.{list,active,get,create,update,addMembers,removeMember,share,revokeShare}` в `MAIN_INVOKE` и опциональные поля `sourceScope?`/`versionId?`/`threadId?`/`conversationId?` в `space.readBlocks`). Проверка: unit-тесты валидации схем и IPC в `src/shared/ipc.test.ts` (`pnpm test -- src/shared/ipc.test.ts`).
- [x] 1.2 Реализовать обработку `contexts.*` и расширенного `space.readBlocks` в `src/main/space-files.ts`, `src/main/space-actions.ts`, `src/main/index.ts`, `src/preload/preload.ts` и `renderer/lib/api.ts`; обновить таблицу `### window.megabrain` в `docs/architecture.md`. Проверка: `pnpm test -- src/shared/architecture-doc.test.ts src/main/space-files.test.ts` и `pnpm test:int`.

## 2. Строка `<ContextBar>` и диалог шаринга `ShareContextDialog`

- [x] 2.1 Создать компонент `renderer/components/context-bar.tsx` (компактная строка активных уровней без ML-жаргона, адаптивное скрытие `[Департамент]` при отсутствии контекста отдела, бейджи `живая`/`снимок от DD.MM`, просмотр источников и кнопка `[+]`, мягкая офлайн-деградация). Проверка: компонентные тесты `renderer/components/context-bar.test.tsx` (`pnpm test -- renderer/components/context-bar.test.tsx`).
- [x] 2.2 Встроить `<ContextBar>` над композером в `renderer/components/space-thread.tsx` и `renderer/components/app.tsx` (`Dialog`), а также пробросить `sourceScope?`/`versionId?` при открытии цитат расшаренных документов в `FilePreviewPane` (`w-[60%]`). Проверка: компонентные тесты `renderer/components/space-context-ui.test.tsx` и `pnpm typecheck`.
- [x] 2.3 Создать `renderer/components/share-context-dialog.tsx` (режимы `share-out` и `attach-here`, выбор цели Space/тред/личный чат, переключатель «Живая ссылка» / «Снимок», опциональный срок действия, обязательный вызов `usePagePreviewOcclude(open)`, нуль inline `style="..."` и RTL-классы). Проверка: компонентные тесты `renderer/components/share-context-dialog.test.tsx` с проверкой `usePagePreviewOcclude` (`pnpm test -- renderer/components/share-context-dialog.test.tsx`).

## 3. Вкладка «Контексты» в `SpaceWorkspace`

- [x] 3.1 Создать `renderer/components/space-contexts.tsx` (списки собственных и входящих расшаренных контекстов Space, создание контекста, добавление/удаление ссылок на файлы и треды без удаления файлов, список и отзыв шарингов, read-only для `viewer`, открытие любого файла-участника строго в правой сплит-панели `FilePreviewPane` шириной `w-[60%]` без `[role="dialog"]` и `fixed inset-0`). Проверка: компонентные тесты `renderer/components/space-contexts.test.tsx` (`pnpm test -- renderer/components/space-contexts.test.tsx`).
- [x] 3.2 Добавить вкладку `"contexts"` («Контексты») в `renderer/components/space-workspace.tsx` рядом с «Треды», «Файлы», «Агенты и MCP» и «Участники» и связать переход из `<ContextBar>` и обновление активных контекстов после шаринга/отзыва. Проверка: `pnpm test -- renderer/components/space-contexts.test.tsx` и `pnpm typecheck`.

## 4. Локализация (9 языков + RTL)

- [x] 4.1 Добавить все новые пользовательские ключи интерфейса этапа 3 (без ML-жаргона) в `renderer/lib/i18n/keys.json` и перевести их во всех 8 словарях (`en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`), проверив RTL-классы (`ms-*`/`me-*`/`ps-*`/`pe-*`/`text-start`). Проверка: `pnpm i18n:keys --check` завершается с 0 ошибок.

## 5. E2E-тест Electron и финальная верификация

- [x] 5.1 Написать и прогнать реальный Electron Playwright E2E тест `test/e2e/space-context-stage3.e2e.ts`: вкладка «Контексты», создание контекста, шаринг `snapshot` в Space B, отображение `<ContextBar>` (с проверкой отсутствия ML-жаргона и скрытия пустого «Департамент»), клик по файлу-участнику и цитате из расшаренного контекста → `FilePreviewPane` `w-[60%]` без `[role="dialog"]`, отзыв шаринга и 0 нарушений CSP. Проверка: `pnpm build && pnpm exec playwright test space-context-stage3 space-context-stage2 space-context`.
- [x] 5.2 Выполнить полную проверку качества `megabrain-client`: `pnpm i18n:keys --check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:int` и `pnpm build`. Проверка: нулевой код выхода всех команд и 100% прохождение тестов.

## Workflow follow-up

- После реализации и верификации этапа 3 во всех трёх репозиториях синхронизировать delta-спеки и заархивировать `space-context-stage-3`.
