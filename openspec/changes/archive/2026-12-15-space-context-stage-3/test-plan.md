# Test Plan

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| Модульные (Vitest unit) | Zod-схемы `src/shared/context.ts`, валидация IPC `MAIN_INVOKE` (`contexts.*`, `space.readBlocks`), `SpaceFilesBridge` (`src/main/space-files.ts`), соответствие `docs/architecture.md` (`architecture-doc.test.ts`), полнота 9 словарей (`pnpm i18n:keys --check`) | Vitest (`pnpm test`), Node | Каждый коммит / CI |
| Компонентные (Vitest + RTL) | `<ContextBar>` (базовые чипы, скрытие пустого `[Департамент]`, чип снимка/живой ссылки, `[+]`, офлайн-деградация, отсутствие ML-жаргона), `SpaceContextsPage` (списки, создание, состав, удаление ссылки, 60%-сплит превью `w-[60%]` без `[role="dialog"]`, отзыв шаринга, `viewer` read-only), `ShareContextDialog` (`live`/`snapshot`, обязательный `usePagePreviewOcclude(open)`) | Vitest + React Testing Library (`jsdom`) | Каждый коммит / CI |
| Интеграционные Main/Preload | IPC-цепочка `preload` ↔ `main` ↔ `SpaceFilesBridge` для `contexts.*` и `space.readBlocks` с `sourceScope`/`versionId` | Vitest (`pnpm test:int`) | Каждый коммит / CI |
| E2E (Electron Playwright) | Полная собранная Electron-версия: вкладка «Контексты», создание/шаринг `live`/`snapshot`, `<ContextBar>` в треде и диалоге, клик по файлу/цитате открывает `FilePreviewPane` (`w-[60%]`, 0 `[role="dialog"]`), 0 ошибок CSP (`style-src 'self'`), отзыв шаринга | Playwright + Electron (`test/e2e/space-context-stage3.e2e.ts`) | Перед завершением этапа / CI |

## Исполнители

- Разработка и автотесты: агент / разработчик `megabrain-client`.
- Приёмка: владелец проекта по результатам `pnpm i18n:keys --check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:int`, `pnpm build` и Playwright E2E.

## Матрица трассировки

### space-context-ui

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Компактная строка `<ContextBar>` над композером в личном чате и треде Space | 3 | Компонентные + Electron E2E | 2.1, 2.2, 5.1 |
| Вкладка «Контексты» в `SpaceWorkspace` с 60% сплит-превью участников | 3 | Компонентные + Интеграционные + Electron E2E | 1.1, 1.2, 3.1, 3.2, 5.1 |
| Диалог шаринга `live`/`snapshot` с `usePagePreviewOcclude`, валидируемыми IPC, 9 языками и строгой CSP | 2 | Модульные + Компонентные + Electron E2E | 1.1, 1.2, 2.3, 4.1, 5.1, 5.2 |

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| Визуальный осмотр вёрстки `<ContextBar>` и вкладки «Контексты» в RTL-локали (`ar`) при узкой и широкой ширине окна | Эстетическая проверка отступов/переносов строк в RTL | Переключение языка в `ar` в собранном клиенте и осмотр `<ContextBar>` и вкладки «Контексты» |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| Сборка контекста в Space A, шаринг снимком в Space B, отображение в `<ContextBar>`, открытие цитаты в 60% сплит-превью и отзыв | `megabrain-client` + `megabrain-core` | В Space B `<ContextBar>` показывает «… · снимок от DD.MM», клик по файлу-участнику или цитате открывает правую панель `w-[60%]` без `[role="dialog"]` и без нарушений CSP, отзыв мгновенно убирает шаринг |

## Критерии приёмки

- 100% сценариев из `specs/space-context-ui/spec.md` покрыты автотестами.
- `pnpm i18n:keys --check` — 0 недостающих ключей во всех 8 словарях.
- `pnpm typecheck` и `pnpm lint` — 0 ошибок.
- `pnpm test` (включая `architecture-doc.test.ts`), `pnpm test:int`, `pnpm build` и Playwright E2E `space-context-stage3.e2e.ts` — 100% прохождение, 0 нарушений CSP, 0 модалок `[role="dialog"]` для превью файлов, 0 ML-жаргона в UI.

## Данные и стенды

- Фикстуры: mock WS-шлюз в Electron E2E (`space-context-stage3.e2e.ts`) с двумя Space (`spc_a`, `spc_b`), файлами `docs/contract.pdf` и `inbox/scan.png`, тредом `#pricing`, именованным контекстом «Тендер Ромашка» и шарингом `snapshot` / `live`.
- Стенды: `jsdom` (Vitest) и headless Electron Playwright (`pnpm exec playwright test space-context-stage3`).
