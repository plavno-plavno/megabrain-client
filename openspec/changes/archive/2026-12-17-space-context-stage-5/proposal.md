# Proposal

## Why

На этапах 1–4 в `megabrain-client` появились `<ContextBar>`, вкладка «Контексты», 60%-сплит превью для PDF/изображений/таблиц/DOCX и блок «Источники». Однако в клиенте ещё не отражены корпоративные уровни иерархии (Департамент по `Department.ancestors[]` и Компания) и курация: `verified` не отображается в цитатах, чипах и шапках превью; чипы «Департамент» и «Компания» не интерактивны и схлопываются в один безымянный чип; во вкладке «Контексты» org-контексты ошибочно попадают в «Доступные из других пространств» с подписью «Живая ссылка»; не показаны предупреждения об истечении `expiresAt`, а cross-scope `.docx` из корпоративного контекста пытается открыться через локальный `readDocx`. Этап 5 завершает пользовательский интерфейс **Megabrain Context v1.0** с нулём ML-жаргона, строгой CSP и 60%-сплит превью.

## What Changes

- **Схемы и проброс метаданных (`src/shared/context.ts`, `src/main/space-files.ts`, `renderer/lib/api.ts`):**
  - Расширить `CitationRef`, `NamedContextSummary/Detail`, `ActiveContextChip`, `ActiveContextsResponse` опциональными полями `sensitivity`, `expiresAt`, `expired`, `level`, `departmentName` и пробрасывать их через `SpaceFiles`.
- **Адаптивный интерактивный `<ContextBar>` (`renderer/components/context-bar.tsx`):**
  - Отображать чипы «Департамент» (по `Department.ancestors[]`, с именем департамента) и «Компания» строго адаптивно (скрывать при отсутствии опубликованных контекстов).
  - Показывать бейдж «Проверено» (`Verified`) и индикацию срока актуальности `expiresAt` на чипах; при наличии `contextId` разрешать кликать чипы Департамента и Компании для inline-инспекции их read-only источников с открытием файла в правой 60% сплит-панели.
- **Бейджи `Verified`, уровня и просрочки в цитатах и 60%-сплит превью:**
  - В `CitationList` и `DbCitationNotice` (`renderer/lib/markdown.tsx`): показывать бейдж «Проверено» (если `verified && !expired`), метку уровня («Компания» / «Департамент») и мягкое предупреждение «Устарело» при истёкшем `expiresAt`.
  - В шапках `FilePreviewPane` (`FileContentPane`, `PdfPagesPreviewPane`, `ImagePreviewPane`, `TablePreviewPane`): вывести компактный компонент `<ContextMetaBadges />` (Verified, уровень, предупреждение о сроке), исправить открытие cross-scope `.docx` через `readSpaceBlocks` и скрывать `onOpenExternal`/`onSave` при наличии `sourceScope`.
- **Read-only секция org-контекстов во вкладке «Контексты» (`renderer/components/space-contexts.tsx`, `share-context-dialog.tsx`):**
  - Вынести контексты с `level === "department" | "company"` в отдельную read-only секцию «Контексты компании и департаментов» с иконками `Globe2`/`Building2`, бейджем «Проверено», датой `expiresAt` и безусловной защитой от редактирования/шаринга; скрыть их из пикера «Подключить сюда» (`ShareContextDialog`), т.к. они уже наследуются автоматически.
  - Показать `expiresAt` для входящих и исходящих шарингов.
- **Локализация (9 языков + RTL), CSP и Electron E2E:**
  - Добавить все новые строки в `keys.json` и 8 словарей (`en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`), соблюдать RTL-классы и 0 inline `style="..."`.
  - Написать реальный Electron Playwright E2E-тест `test/e2e/space-context-stage5.e2e.ts`.
- **Отложено на следующие этапы (Post-MVP):**
  - Аудиопросмотрщик `AudioPreviewPane` (кастомная main-схема с `Range`-запросами под CSP `media-src 'self'`) — отложен вместе с Post-MVP этапом аудио/ASR.
  - Кураторские мутации (изменение `Verified`/`sensitivity`/`expires_at`) в десктоп-клиенте — выполняются в Cortex Admin Console `/contexts`.

## Capabilities

### New Capabilities

_(нет — все изменения расширяют существующий capability `space-context-ui`)_

### Modified Capabilities
- `space-context-ui`: адаптивные интерактивные чипы Департамента/Компании в `<ContextBar>`, бейджи «Проверено» / уровня / просрочки в `CitationList` и 60%-сплит превью, выделенная read-only секция org-контекстов во вкладке «Контексты», корректный cross-scope предпросмотр `.docx`, 9 языков + RTL и 0 нарушений CSP.

## Impact

- Файлы клиента: `src/shared/context.ts`, `src/main/space-files.ts`, `renderer/lib/api.ts`, `renderer/lib/markdown.tsx`, `renderer/components/{context-bar,context-meta-badges,markdown-preview,pdf-pages-preview,image-preview,table-preview,space-contexts,share-context-dialog,space-thread,app}.tsx`, `renderer/lib/i18n/*.json`, `test/e2e/space-context-stage5.e2e.ts`.
- Совместимость: 100% обратно совместимо со старыми шлюзами (все новые поля опциональные, уровень выводится из `scope` при отсутствии `level`).
- Безопасность и UX: строгое соблюдение `AGENTS.md` (правая 60% сплит-панель `w-[60%]`, 0 модалок для превью), CSP `style-src 'self'`, 0 ML-жаргона.
