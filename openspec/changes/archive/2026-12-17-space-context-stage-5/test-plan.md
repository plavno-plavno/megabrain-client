# Test Plan

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| **Unit (`src/`)** | Zod-схемы `src/shared/context.ts` (`sensitivity`, `expiresAt`, `expired`, `level`, `departmentName`), проброс полей в `src/main/space-files.ts`, проверка `docs/architecture.md` | Vitest (`pnpm test`, `pnpm test:int`) | На каждый коммит / PR |
| **Component (`renderer/`)** | `<ContextMetaBadges />`, адаптивные и интерактивные чипы Департамента/Компании + `Verified`/просрочка в `context-bar.test.tsx`, бейджи `Verified`/уровня/просрочки в `markdown-citations.test.tsx`, шапки превью + cross-scope `.docx` в `space-context-ui.test.tsx`, выделенная read-only секция org-контекстов в `space-contexts.test.tsx`, 0 `[role="dialog"]`, 0 `[style]`, 0 ML-жаргона | Vitest + React Testing Library (`pnpm test`) | На каждый коммит / PR |
| **i18n & Static** | 100% покрытие всех ключей во всех 8 словарях (`en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`), RTL-логика, ESLint, `tsc --noEmit`, production Next.js + Electron сборка | `pnpm i18n:keys --check`, `pnpm lint`, `pnpm typecheck`, `pnpm build` | На каждый PR |
| **Electron Playwright E2E** | Сквозной `space-context-stage5.e2e.ts` + полная регрессия `space-context-stage4`, `space-context-stage3`, `space-context-stage2`, `space-context` на реальной сборке Electron с `mock-gateway` и `mock-cortex` | Playwright Electron (`pnpm exec playwright test ...`) | Перед завершением этапа |

## Исполнители

- Все уровни тестов выполняются локально и в CI без внешнего интернета (через `mock-gateway` и `mock-cortex`).

## Матрица трассировки

### `space-context-ui`

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Адаптивные интерактивные чипы Департамента и Компании с бейджем `Verified` в `<ContextBar>` | 2 | Component + Electron E2E | 1.1, 2.1, 4.1 |
| Бейджи «Проверено», уровня источника и просрочки в цитатах, 60%-превью и вкладке «Контексты» | 2 | Component + Electron E2E | 1.1, 2.2, 2.3, 4.1 |
| Локализация Stage 5 на 9 языков с RTL и регрессия Electron E2E | 1 | i18n + Build + Electron E2E | 3.1, 4.1, 4.2 |

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| Нет (все визуально значимые свойства — `w-[60%]`, 0 `[role="dialog"]`, 0 `[style]`, CSP, бейджи, RTL-классы — проверяются в компонентных и Electron E2E-тестах) | — | — |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| В треде Space присутствуют контекст Департамента «Продажи» (`Verified`), контекст Компании (`Verified`), цитата из Компании и просроченная цитата | Client (+ Mock Gateway/Cortex) | `<ContextBar>` показывает оба чипа с «Проверено»; клик по чипу «Продажи» раскрывает файлы и открывает `.docx` в 60% панели через `context.blocks`; цитата Компании показывает «Проверено» + «Компания», просроченная — «Устарело»; во вкладке «Контексты» org-контексты выделены в read-only секцию; 0 `[role="dialog"]`, 0 консольных ошибок, 0 нарушений CSP |
| Пользователь без опубликованного контекста Департамента | Client (+ Mock Gateway/Cortex) | Чип Департамента скрыт в `<ContextBar>`, остальные уровни работают штатно |

## Критерии приёмки

- `pnpm i18n:keys --check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm test:int`, `pnpm build` завершаются с кодом 0.
- `pnpm exec playwright test space-context-stage5 space-context-stage4 space-context-stage3 space-context-stage2 space-context` проходит 100% с 0 `[role="dialog"]` для превью, 0 консольных ошибок и 0 нарушений CSP.

## Данные и стенды

- In-process `mock-gateway.ts` + `mock-cortex.ts`, реальный Electron binary.
