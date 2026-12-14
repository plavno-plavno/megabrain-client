# Tasks

## 1. Главный процесс, IPC `quotas.get` и модель ленты (`src/shared`, `src/main`, `src/preload`)

- [x] 1.1 Добавить `quotas.get` в `MAIN_INVOKE` (`src/shared/ipc.ts`), `getQuotas` в `src/preload/preload.ts`, `renderer/lib/api.ts`, `src/main/main.ts` и `CortexApi.getQuotas()` (`GET /api/v1/me/quotas` с валидацией `UserQuotaSnapshot` и мягкой обработкой `404` → `null`) в `src/main/session/cortex-api.ts`; обновить таблицу `window.megabrain` в `docs/architecture.md` и покрыть тестами `src/shared/ipc.test.ts`, `src/shared/architecture-doc.test.ts`, `src/main/session/cortex-api.test.ts`. Проверка: `pnpm vitest run src/shared/ipc.test.ts src/shared/architecture-doc.test.ts src/main/session/cortex-api.test.ts` завершается с кодом `0`.
- [x] 1.2 Добавить `kind: "quota_exceeded"` в `DialogItem` и обработку `StreamEvent` типа `quota.exceeded` в `src/shared/dialog.ts`, а также проброс `error.code === "quota_exceeded"` с объектом `quota` в `src/main/core.ts`; покрыть тестами `src/shared/dialog.test.ts`. Проверка: `pnpm vitest run src/shared/dialog.test.ts` завершается с кодом `0`.

## 2. Компоненты UI квот, блокировка композера и локализация (`renderer/`)

- [x] 2.1 Реализовать `renderer/components/quota-indicator.tsx` (компактный индикатор в боковой панели, поповер с `<progress>` без inline `style=` для сессионного N-часового окна, недельного лимита и бюджета отдела, статус до первого запроса при `resetsAt = null`, предупреждение `>= 80%`, кнопка «Обновить») и статические стили `<progress>` в `renderer/app/globals.css`; покрыть модульными тестами `renderer/components/quota-indicator.test.tsx`. Проверка: `pnpm vitest run renderer/components/quota-indicator.test.tsx` завершается с кодом `0`.
- [x] 2.2 Реализовать `renderer/components/quota-exceeded-banner.tsx` и интегрировать отображение карточки `quota_exceeded`, баннера обратного отсчёта и блокировку отправки до `resetsAt` (с авторазблокировкой через `quotas.get` и кнопкой «Проверить статус») в личном диалоге (`renderer/components/app.tsx`) и тредах Space (`renderer/components/space-thread.tsx`); покрыть модульными тестами. Проверка: `pnpm vitest run renderer/components/quota-indicator.test.tsx renderer/components/space-thread.test.tsx` завершается с кодом `0`.
- [x] 2.3 Добавить переводы всех новых строк индикатора квот, поповера и карточки жёсткого стопа во все 9 локалей (`ru`, `en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`), пересобрать `renderer/lib/i18n/keys.json` и проверить RTL-отображение. Проверка: `pnpm i18n:keys --check && pnpm vitest run renderer/lib/i18n/i18n.test.tsx` завершается с кодом `0`.

## 3. E2E-тесты Electron и финальная проверка

- [x] 3.1 Расширить `test/mocks/mock-gateway.ts` поддержкой `quota.exceeded` и `error { code: "quota_exceeded", quota }`, создать e2e-набор `test/e2e/token-quotas.e2e.ts` в реальном Electron (индикатор, поповер, жёсткий стоп по бюджету отдела в Space-треде и личном чате, блокировка композера, снятие блокировки по «Проверить статус» / `resetsAt`, 0 нарушений CSP) и прогнать полный цикл проверок. Проверка: `pnpm check && pnpm e2e && openspec validate token-quotas --strict` завершаются с кодом `0`.
- [x] 3.2 Провести сквозную проверку на стенде (`megabrain-cortex` + `megabrain-core` + `scripts/stand.sh`) и ручной визуальный осмотр светлой/тёмной тем и RTL (`ar`, `ur`). Проверка: результаты зафиксированы в протоколе приёмки.

## Workflow follow-up

- После реализации и приёмки выполнить `openspec verify token-quotas` и заархивировать change (`openspec archive token-quotas`).
