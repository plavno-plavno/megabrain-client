# Test Plan

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| Модульные (Vitest unit) | Zod-схемы `ContextTableResult`/`isTabularPath`, валидация IPC `space.readTable` (`.strict()`, запрет `.derived/` и `..`), `SpaceFiles.readTable` и `SpaceActions.readTable` (серверный `context.table`, локальный fallback `exceljs`/CSV `;`, лимит 10 МБ, отсутствие fallback на чужой Space при cross-scope), `architecture-doc.test.ts`, `pnpm i18n:keys --check` | Vitest (`pnpm test`), Node 24 | Каждый коммит / CI |
| Компонентные (Vitest + RTL) | `TablePreviewPane` (вкладки листов, автовыбор `anchor.sheet`, подсветка `rowStart..rowEnd` и `col`, фильтрация, truncated-заметка, 0 `[role="dialog"]`, 0 inline `style="..."`, 0 ML-жаргона), `CitationList` (`table` и `db` карточки), `SpaceThreadView` и `SpaceFilesPage` (открытие `.xlsx`/`.csv` в `w-[60%]` `FilePreviewPane`) | Vitest + React Testing Library (`jsdom`) | Каждый коммит / CI |
| Интеграционные Main/Preload | IPC-цепочка `preload` ↔ `main` ↔ `SpaceFiles` для `space.readTable` | Vitest (`pnpm test:int`) | Каждый коммит / CI |
| E2E (Electron Playwright) | Собранная Electron-версия: клик по цитате `table` в треде Space → `FilePreviewPane` `w-[60%]` с `TablePreviewPane` на нужном листе с подсвеченными строками и интерактивным чатом слева, переключение листа, фильтр, клик по `.xlsx` в «Файлах», цитата `db` без падения, 0 `[role="dialog"]`, 0 нарушений CSP | Playwright + Electron (`test/e2e/space-context-stage4.e2e.ts`) | Перед завершением этапа / CI |

## Исполнители

- Разработка и автотесты: агент / разработчик `megabrain-client`.
- Приёмка: владелец проекта по результатам `pnpm i18n:keys --check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:int`, `pnpm build` и Playwright E2E.

## Матрица трассировки

### space-context-ui

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Встроенный табличный просмотрщик `TablePreviewPane` в правой 60% сплит-панели | 2 | Компонентные + Electron E2E | 2.1, 2.2, 4.1 |
| Безопасный IPC `space.readTable`, цитаты `table`/`db`, 9 языков и `docs/architecture.md` | 2 | Модульные + Компонентные + Electron E2E | 1.1, 1.2, 2.2, 3.1, 4.1, 4.2 |

## Критерии приёмки

- 100% сценариев из `specs/space-context-ui/spec.md` покрыты автотестами.
- `pnpm i18n:keys --check` — 0 недостающих ключей во всех 8 словарях.
- `pnpm typecheck`, `pnpm lint`, `pnpm test` (включая `architecture-doc.test.ts`), `pnpm test:int`, `pnpm build` и Electron Playwright E2E `space-context-stage4.e2e.ts` проходят на 100% с 0 нарушений CSP и 0 `[role="dialog"]` для превью файлов.
