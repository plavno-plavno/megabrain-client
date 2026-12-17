# Tasks

## 1. Общие схемы и проброс метаданных Stage 5

- [x] 1.1 Расширить `src/shared/context.ts` (`ContextSensitivity`, опциональные поля `level?`, `expiresAt?`, `expired?`, `sensitivity?`, `departmentName?` на `CitationRef`, `NamedContextSummary/Detail`, `ActiveContextChip`, `ContextBlocksResult`, `ContextTableResult`) и пробросить их в `src/main/space-files.ts` (`activeContexts`, `readBlocks`, `readTable`) и `renderer/lib/api.ts`. Проверка: `pnpm exec vitest run src/shared/ipc.test.ts src/shared/architecture-doc.test.ts src/main/space-files.test.ts` и `pnpm typecheck`.

## 2. Адаптивный `<ContextBar>`, бейджи `Verified`/просрочки, 60%-превью и вкладка «Контексты»

- [x] 2.1 Создать `renderer/components/context-meta-badges.tsx` (`inferContextLevelFromScope`, `isContextExpired`, `<ContextMetaBadges />` с бейджами «Проверено», «Компания»/«Департамент» и «Устарело» без inline `style="..."` и с RTL-классами) и обновить `renderer/components/context-bar.tsx`: адаптивные чипы Департамента (по `Department.ancestors[]` с названием отдела) и Компании, бейдж «Проверено» / индикация просрочки, интерактивная inline-инспекция org-чипов при наличии `contextId` и проброс метаданных в `onOpenFile`. Проверка: расширенные тесты `renderer/components/context-bar.test.tsx`.
- [x] 2.2 Обновить `renderer/lib/markdown.tsx` (`CitationList`, `DbCitationNotice` с бейджами «Проверено», уровня и «Устарело»), `renderer/components/markdown-preview.tsx` (шапка `<ContextMetaBadges />`, маршрутизация cross-scope `.docx` в `FileContentPane` через `space.readBlocks`, скрытие `onOpenExternal`/`onSave` при `sourceScope`), `pdf-pages-preview.tsx`, `image-preview.tsx`, `table-preview.tsx`, а также `space-thread.tsx` и `app.tsx` (проброс метаданных в `FilePreviewPane`). Проверка: `renderer/lib/markdown-citations.test.tsx`, `renderer/components/space-context-ui.test.tsx`, `renderer/components/table-preview.test.tsx` и `pnpm typecheck`.
- [x] 2.3 Обновить `renderer/components/space-contexts.tsx` (отдельная read-only секция «Контексты компании и департаментов» с иконками `Globe2`/`Building2`, бейджем «Проверено», `expiresAt` и безусловной защитой от мутаций/шаринга; отображение `expiresAt` на шарингах; проброс метаданных в 60% `FilePreviewPane`) и `renderer/components/share-context-dialog.tsx` (исключить `department`/`company` из пикера «Подключить сюда»). Проверка: расширенные тесты `renderer/components/space-contexts.test.tsx` и `renderer/components/share-context-dialog.test.tsx`.

## 3. Локализация (9 языков + RTL)

- [x] 3.1 Извлечь все новые ключи в `renderer/lib/i18n/keys.json` (`pnpm i18n:keys`) и перевести их во всех 8 нерусских словарях (`en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`) без ML-жаргона, проверив логические RTL-классы. Проверка: `pnpm i18n:keys --check` (0 ошибок) и `renderer/lib/i18n/i18n.test.tsx`.

## 4. Electron Playwright E2E и полная верификация

- [x] 4.1 Написать и прогнать реальный Electron Playwright E2E-тест `test/e2e/space-context-stage5.e2e.ts`: адаптивные чипы Департамента («Продажи») и Компании в `<ContextBar>` с «Проверено» и inline-инспекцией, скрытие пустого Департамента, цитаты Компании (`Verified`) и просроченного источника (`Устарело`), открытие cross-scope `.docx` и PDF в 60% `FilePreviewPane` с бейджами в шапке и интерактивным чатом слева, read-only секция org-контекстов во вкладке «Контексты», 0 `[role="dialog"]` для превью, 0 консольных ошибок и 0 нарушений CSP. Проверка: `pnpm build && pnpm exec playwright test space-context-stage5 space-context-stage4 space-context-stage3 space-context-stage2 space-context`.
- [x] 4.2 Выполнить полную проверку качества `megabrain-client`: `pnpm i18n:keys --check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:int` и `pnpm build`. Проверка: нулевой код выхода всех команд и 100% прохождение тестов.

## Workflow follow-up

- После реализации и верификации этапа 5 во всех трёх репозиториях синхронизировать delta-спеки и заархивировать `space-context-stage-5`.
