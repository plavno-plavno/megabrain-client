# Design

## Context

См. [proposal.md](./proposal.md) и `megabrain-core/docs/concept/megabrain-context-concept.md` (§6, §11, §12). В `megabrain-client` уже реализованы:
- `<ContextBar>` (`renderer/components/context-bar.tsx`) с `contexts.active` и inline-инспекцией `named` чипов;
- `CitationList` и `DbCitationNotice` (`renderer/lib/markdown.tsx`);
- правая 60% сплит-панель `FilePreviewPane` (`w-[60%]`, `markdown-preview.tsx`) с `PdfPagesPreviewPane`, `ImagePreviewPane`, `TablePreviewPane`, `DocxEditorPane` и `FileContentPane`;
- вкладка «Контексты» (`renderer/components/space-contexts.tsx`) и диалог шаринга (`share-context-dialog.tsx`);
- строгая CSP (`style-src 'self'`, 0 inline `style="..."`), 9 языков (`ru`, `en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`) с RTL и обязательная проверка `pnpm i18n:keys --check`.

Аудит выявил конкретные пробелы для Этапа 5:
1. `ActiveContextChip.verified` и `CitationRef.verified` уже есть в `src/shared/context.ts`, но нигде не рендерятся.
2. `ContextBar` схлопывает все `department`-элементы в один некликабельный `<span>` и не поддерживает инспекцию `department`/`company` чипов.
3. `SpaceContextsPage` относит `department`/`company` контексты к «Доступные из других пространств» с подписью «Живая ссылка» и опирается только на `detail.readOnly`.
4. `StoredFilePreviewPane` направляет cross-scope `.docx` (из `dept:*`/`company:*` или шаринга) в `LazyDocxEditorPane` (`readDocx`), который не поддерживает `sourceScope`, и не скрывает `onOpenExternal`/`onSave` при наличии `sourceScope` в `PdfPagesPreviewPane`/`ImagePreviewPane`/`FileContentPane`.
5. Отсутствуют поля `expiresAt`, `expired`, `sensitivity`, `level`, `departmentName` в `src/shared/context.ts` (Zod обрезает неизвестные поля в `FilesReply`!) и их визуальные индикаторы.

## Goals / Non-Goals

**Goals:**
- Сделать корпоративные уровни (Департамент по `Department.ancestors[]` и Компания) прозрачными, понятными и не перегружающими интерфейс (адаптивный показ Департамента, ноль ML-жаргона).
- Показывать статус «Проверено» (`Verified`), уровень источника и предупреждение «Устарело» (при истёкшем `expiresAt`) согласованно во всех точках: `<ContextBar>`, `CitationList`, `DbCitationNotice`, шапки 60% сплит-превью и вкладка «Контексты».
- Исправить cross-scope предпросмотр `.docx` (через `readSpaceBlocks` в 60% панели) и единообразно скрывать невозможные для cross-scope кнопки «Открыть в системе» / «Сохранить».
- Сохранить все инварианты клиента: `w-[60%]` сплит-превью без модалок (`AGENTS.md`), 0 inline `style="..."`, 9 языков + RTL и зелёные Electron Playwright E2E.

**Non-Goals:**
- Изменение `Verified` / `sensitivity` / `expiresAt` в десктоп-клиенте (делается в Cortex Admin Console `/contexts`).
- Аудиопросмотрщик `AudioPreviewPane` (Post-MVP).

## Decisions

### 1. Общие схемы (`src/shared/context.ts`, `src/main/space-files.ts`)
- Добавить `ContextSensitivity = z.enum(["public", "internal", "confidential"])`.
- Расширить опциональными полями:
  - `CitationRef`: `level?: ContextLevel`, `expiresAt?: z.iso.datetime()`, `expired?: boolean`, `sensitivity?: ContextSensitivity`, `departmentName?: z.string().max(200)`.
  - `NamedContextSummary` (и `NamedContextDetail`): `expiresAt?: z.iso.datetime()`, `sensitivity?: ContextSensitivity`, `departmentName?: z.string().max(200)`.
  - `ActiveContextChip`: `expiresAt?: z.iso.datetime()`, `expired?: boolean`, `sensitivity?: ContextSensitivity`, `departmentName?: z.string().max(200)`, `level?: ContextLevel`.
  - `ContextBlocksResult` и `ContextTableResult`: опциональные `verified?: boolean`, `expiresAt?: z.iso.datetime()`, `sensitivity?: ContextSensitivity`.
- В `src/main/space-files.ts`: аккуратно пробрасывать новые опциональные поля в `readBlocks`, `readTable`, `activeContexts`.
- Хелперы (в `renderer/components/context-meta-badges.tsx`):
  - `inferContextLevelFromScope(scope?: string, explicit?: ContextLevel): ContextLevel | undefined` (`company:*` → `"company"`, `dept:*` → `"department"`, `shared:*` → `"space"`, `personal:*` → `"personal"`).
  - `isContextExpired(expiresAt?: string, explicitExpired?: boolean): boolean`.

### 2. Переиспользуемый компонент `<ContextMetaBadges />` (`renderer/components/context-meta-badges.tsx`)
- Компактные бейджи без inline `style="..."` и с RTL-классами (`ms-*`/`me-*`/`gap-1`):
  - **Уровень** (только для `company` / `department`): `Globe2` + `t("Компания")` или `Building2` + `departmentName || t("Департамент")` (`data-testid="context-level-badge"`, `data-context-level={level}`).
  - **Verified** (только при `verified && !expired`): `ShieldCheck` + `t("Проверено")` (`data-testid="context-verified-badge"`).
  - **Просрочено / срок** (`expiresAt` или `expired`): при `isExpired` — `AlertTriangle` + `t("Устарело")` (`data-testid="context-expired-badge"`); при будущем `expiresAt` (в подробном виде / шапке превью) — компактная дата `t("Актуально до {date}", { date })`.

### 3. Адаптивный интерактивный `<ContextBar>` (`renderer/components/context-bar.tsx`)
- Собирать все `departmentChips = serverItems.filter(c => c.kind === "department")` и `companyChips = serverItems.filter(c => c.kind === "company")` (а если `hasDepartmentContext`/`hasCompanyContext` true при пустом списке соответствующих `items`, рендерить fallback-чип «Департамент» / «Компания» для обратной совместимости).
- Если у `department`/`company` чипа есть `contextId`, рендерить его как `<button>` с тем же inline-механизмом `inspectChip(chip)` → раскрывает `context-chip-sources` (с бейджем `Verified` и датой `expiresAt`) и открывает файлы в 60% `FilePreviewPane` (передавая `sourceScope`, `verified`, `level`, `expiresAt`, `departmentName`).
- Если `contextId` отсутствует — рендерить компактный информационный `<span>` с `Verified` при наличии.
- Не показывать `department` вообще, если `!hasDepartmentContext && departmentChips.length === 0`.

### 4. Цитаты (`renderer/lib/markdown.tsx`) и 60%-сплит превью (`markdown-preview.tsx` и просмотрщики)
- `CitationList` и `DbCitationNotice`:
  - Показывать `Verified` (`ShieldCheck`, `data-testid="citation-verified-badge"`) когда `c.verified && !expired`.
  - Показывать метку уровня (`Компания` / `Департамент`, `data-citation-level`) для `company`/`department` цитат.
  - Показывать предупреждение «Устарело» (`data-testid="citation-expired-badge"`) при `isContextExpired(c.expiresAt, c.expired)`.
- `StoredFilePreviewPane` (`markdown-preview.tsx`) + `FileContentPane` + `PdfPagesPreviewPane` + `ImagePreviewPane` + `TablePreviewPane`:
  - Добавить опциональные пропы `verified?: boolean`, `contextLevel?: ContextLevel`, `departmentName?: string`, `expiresAt?: string`, `expired?: boolean` и рендерить `<ContextMetaBadges />` в шапке превью.
  - При `isDocxPath(path) && (sourceScope || versionId)` маршрутизировать в `FileContentPane` (читает через `space.readBlocks`) вместо `LazyDocxEditorPane`, чтобы `.docx` из `dept:*`/`company:*` и расшаренных снимков открывался без ошибок!
  - Во всех просмотрщиках скрывать `onOpenExternal` и `onSave`, когда задан `sourceScope`.
  - Пробрасывать `verified`, `contextLevel`, `departmentName`, `expiresAt`, `expired` из `SpaceThreadView`, `Dialog` (`app.tsx`), `SpaceContextsPage` и `ContextBar` в `FilePreviewPane`.

### 5. Вкладка «Контексты» (`space-contexts.tsx`) и `ShareContextDialog`
- Разделить список в `SpaceContextsPage` на 3 понятные группы:
  1. **Свои контексты** (`!c.sharedVia && c.scopeId === currentScope && c.level !== "department" && c.level !== "company"`)
  2. **Доступные из других пространств** (`Boolean(c.sharedVia) && c.level !== "department" && c.level !== "company"`)
  3. **Контексты компании и департаментов** (`c.level === "department" || c.level === "company"`, секция отображается адаптивно, только если список непустой!)
- Для `level === "department" || level === "company"`: безусловно `readOnly = true` (скрыты кнопки «Поделиться…», «+ Файл», «+ Тред», удаление ссылок и блок управления шарингами), иконки `Globe2`/`Building2`, бейдж «Проверено» и дата `expiresAt`.
- В `ShareContextDialog` (`attach-here`): фильтровать `c.level !== "department" && c.level !== "company"`.
- Отображать `expiresAt` для шарингов (`ContextShareRecord.expiresAt`, `SharedViaInfo.expiresAt`).

## Risks / Trade-offs

- **[Risk] Старые моки шлюза в E2E/unit тестах не передают новые поля** → Все новые поля строго опциональны; уровень выводится из `scope`; существующие тесты Stages 1–4 остаются полностью зелёными.
- **[Risk] Нарушение CSP `style-src 'self'` или RTL** → Все новые бейджи и секции используют только Tailwind-классы с логическими отступами (`ms-*`/`me-*`/`border-s`/`text-start`), проверяется `querySelectorAll('[style]')` и `securitypolicyviolation` в Electron E2E.
