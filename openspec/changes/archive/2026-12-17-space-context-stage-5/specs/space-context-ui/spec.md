# Spec Delta: space-context-ui

## ADDED Requirements

### Requirement: Адаптивные интерактивные чипы Департамента и Компании с бейджем `Verified` в `<ContextBar>`
`<ContextBar>` SHALL отображать чип(ы) Департамента (с названием отдела из `Department.ancestors[]`) и чип Компании строго адаптивно (скрывая уровень при отсутствии опубликованного контекста), показывать бейдж «Проверено» (`Verified`) и предупреждение при истечении `expiresAt`, а при наличии `contextId` открывать inline-список read-only источников с предпросмотром файлов в правой 60% сплит-панели `w-[60%]` без модальных окон и ML-жаргона (концепт контекстов 6, 11, 12; AGENTS.md).

#### Scenario: Отображение и инспекция верифицированного контекста Департамента и Компании
- **WHEN** `contexts.active` возвращает `hasDepartmentContext: true` с чипом `{ kind: "department", contextId: "ctx_dept", label: "Продажи", verified: true, sourceScope: "dept:7" }` и `hasCompanyContext: true` с чипом `{ kind: "company", contextId: "ctx_co", label: "Компания", verified: true, sourceScope: "company:acme" }`
- **THEN** в `<ContextBar>` отображаются оба чипа с бейджем «Проверено», а клик по чипу «Продажи» раскрывает его read-only файлы и открывает выбранный файл в правой 60% панели `FilePreviewPane` без `[role="dialog"]` и без inline `style="..."`

#### Scenario: Скрытие пустого уровня Департамента
- **WHEN** `contexts.active` возвращает `hasDepartmentContext: false` и среди `items` нет элементов `kind: "department"`
- **THEN** чип Департамента не рендерится в `<ContextBar>`

### Requirement: Бейджи «Проверено», уровня источника и просрочки в цитатах, 60%-превью и вкладке «Контексты»
`CitationList`, `DbCitationNotice` и шапки `FilePreviewPane` SHALL отображать бейдж «Проверено» (`verified && !expired`), уровень («Компания»/«Департамент») и предупреждение «Устарело» при истёкшем `expiresAt`. Во вкладке «Контексты» org-контексты SHALL выделяться в read-only секцию, а cross-scope `.docx` MUST открываться через `space.readBlocks` в 60% панели (концепт контекстов 6, 11, 12; AGENTS.md).

#### Scenario: Цитата из канонического регламента Компании и просроченного документа
- **WHEN** ответ агента содержит цитату `[1]` из `company:acme` (`verified: true`) и цитату `[2]` с истёкшим `expiresAt`
- **THEN** карточка `[1]` показывает бейдж «Проверено» и метку «Компания», карточка `[2]` показывает предупреждение «Устарело» (без бейджа «Проверено»), а клик по `[1]` открывает правую 60% сплит-панель с теми же бейджами в шапке и без кнопок системного открытия/сохранения для cross-scope

#### Scenario: Выделенная read-only секция org-контекстов во вкладке «Контексты» и cross-scope `.docx`
- **WHEN** пользователь (даже с ролью `owner` в Space) открывает вкладку «Контексты», где присутствуют контекст уровня `company` и контекст уровня `department`
- **THEN** они отображаются в секции «Контексты компании и департаментов» с бейджами «Проверено»/срока, без кнопок редактирования, удаления и шаринга, и скрыты в диалоге «Подключить сюда»
- **AND** клик по `.docx`-файлу внутри org-контекста открывает его в 60% панели через `space.readBlocks` с 0 `[role="dialog"]` и 0 нарушений CSP

### Requirement: Локализация Stage 5 на 9 языков с RTL и регрессия Electron E2E
Все новые строки Stage 5 в `megabrain-client` SHALL быть извлечены в `keys.json` и переведены на 8 языков (`en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`) без ML-жаргона с использованием логических RTL-классов. Сквозной Electron Playwright E2E-тест `space-context-stage5.e2e.ts` SHALL подтверждать адаптивные чипы, бейджи «Проверено»/«Устарело», 60%-превью org-файлов, 0 `[role="dialog"]` и 0 нарушений CSP (концепт контекстов 11, 12; AGENTS.md).

#### Scenario: Полная проверка локализации и Electron Playwright E2E
- **WHEN** запускаются `pnpm i18n:keys --check`, `pnpm build` и `playwright test space-context-stage5`
- **THEN** все 8 словарей имеют 100% покрытие ключей без ошибок, а E2E проходит с 0 консольных ошибок и 0 нарушений CSP
