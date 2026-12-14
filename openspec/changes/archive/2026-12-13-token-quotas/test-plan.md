# Test Plan: `token-quotas` (`megabrain-client`)

## Уровни тестов

| Уровень | Что проверяет | Инструменты и стенд | Когда запускается |
|---|---|---|---|
| Unit (shared & main) | IPC-схема `quotas.get` (`src/shared/ipc.test.ts`), соответствие `docs/architecture.md` (`architecture-doc.test.ts`), применение `quota.exceeded` в ленте (`src/shared/dialog.test.ts`), вызов `GET /api/v1/me/quotas` и обработка `404` в `CortexApi` (`src/main/session/cortex-api.test.ts`), обработка `error.code === "quota_exceeded"` в `src/main/core.ts` | Vitest (`--project unit`) | Каждый коммит (`pnpm test`) |
| Unit (renderer & i18n) | Рендер `QuotaIndicator` (активное окно, `>= 80%` предупреждение, неактивное окно `resetsAt = null`, бюджет отдела, отсутствие inline `style=`), `QuotaExceededBanner` (уровни `user`/`department`/`tenant`, блокировка композера, авторазблокировка по таймеру и кнопка «Проверить статус»), полнота словарей всех 9 локалей и RTL (`ar`, `ur`) | Vitest + Testing Library (`renderer/components/quota-indicator.test.tsx`, `renderer/lib/i18n/i18n.test.tsx`) | Каждый коммит (`pnpm test && pnpm i18n:keys --check`) |
| E2E (Electron) | Полный UI-сценарий в реальном Electron против `mock-gateway` и mock-cortex: загрузка `quotas.get`, раскрытие поповера с сессионным/недельным окнами и отделом, получение `quota.exceeded` в личном диалоге и Space-треде, блокировка отправки и снятие блокировки после «Проверить статус» / `resetsAt`, 0 нарушений CSP | Playwright Electron (`test/e2e/token-quotas.e2e.ts`) | Перед PR / релизом (`pnpm e2e`) |
| Сквозной на стенде | Реальные `megabrain-cortex` + `megabrain-core` + `megabrain-client`: отображение взвешенного расхода, срабатывание жёсткого стопа и досрочная разблокировка после сброса админом | Стенд `megabrain-core/infra/stand` + `scripts/stand.sh` | При приёмке |

## Исполнители

- Автотесты всех уровней (Vitest unit, i18n, Playwright Electron e2e) разрабатывает и запускает разработчик; названия тестов соответствуют названиям сценариев в спеке.
- Сквозную проверку на стенде и визуальный осмотр RTL выполняет разработчик; приёмку подписывает владелец продукта.

## Матрица трассировки

### quota-indicator-ui

| Требование | Сценариев | Уровень | Задачи |
|---|---:|---|---|
| Безопасное получение состояния квот через главный процесс | 2 | Unit (shared & main) | 1.1 |
| Индикатор сессионного, недельного лимита и бюджета отдела | 3 | Unit (renderer & i18n), E2E (Electron) | 2.1, 3.1 |
| Карточка жёсткого стопа и блокировка композера до resetsAt | 2 | Unit (shared & main), Unit (renderer & i18n), E2E (Electron) | 1.2, 2.2, 3.1 |
| Локализация и RTL-поддержка интерфейса квот | 1 | Unit (renderer & i18n) | 2.3 |

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| Визуальный осмотр индикатора, поповера и карточки жёсткого стопа в светлой/тёмной теме и в RTL-локали (`ar`, `ur`) | Тонкая типографика, переносы локализованных дат и визуальный баланс прогресс-баров оцениваются глазами | Ручной просмотр в собранном Electron-клиенте на стенде при переключении тем и языков |

## Сквозные сценарии

| Сценарий | Приложения | Наблюдаемый результат |
|---|---|---|
| Индикатор и жёсткий стоп при исчерпании сессионного окна или бюджета отдела | `megabrain-cortex`, `megabrain-core`, `megabrain-client` | После ответов агента индикатор обновляет проценты сессионного и недельного окон; при исчерпании бюджета отдела в ленте появляется карточка с названием отдела и временем сброса, композер блокируется; после сброса/бонуса в админке и клика «Проверить статус» отправка снова доступна |

## Критерии приёмки

- Все 8 сценариев по 4 требованиям спеки `quota-indicator-ui` покрыты автотестами (100% матрицы трассировки) и проходят без пропусков.
- 0 нарушений CSP в Electron e2e (`src/main/csp.ts` не ослабляется).
- Команды `pnpm check`, `pnpm i18n:keys --check`, `pnpm e2e` и `openspec validate token-quotas --strict` завершаются с кодом `0`.
- Таблица `window.megabrain` в `docs/architecture.md` обновлена и проходит `architecture-doc.test.ts`.

## Данные и стенды

- Расширенный `test/mocks/mock-gateway.ts` и mock-cortex в Electron e2e с поддержкой `GET /api/v1/me/quotas` (переключаемые состояния: норма, `>= 80%`, `blocked: true` по отделу, разблокировка) и отправкой `quota.exceeded` / `error.code = "quota_exceeded"`.
- Локальный стенд `megabrain-core/infra/stand` + `megabrain-cortex` + `scripts/stand.sh`.
