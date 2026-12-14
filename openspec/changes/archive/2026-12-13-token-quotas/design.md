# Design: Индикатор возобновляемых квот и UX жёсткого стопа (`megabrain-client`)

## Context

Мотивация и границы изменения описаны в [proposal.md](./proposal.md) и согласованы с `megabrain-cortex` (`GET /api/v1/me/quotas`) и `megabrain-core` (`ErrorCode = "quota_exceeded"`, `StreamEvent` `quota.exceeded`). В `megabrain-client`:
- главный процесс общается с Cortex через `CortexApi` (`src/main/session/cortex-api.ts`), держа сессионный токен строго вне renderer;
- все IPC-каналы описаны Zod-схемами в `src/shared/ipc.ts` и документированы в `docs/architecture.md` (контролируется тестом `src/shared/architecture-doc.test.ts`);
- лента личного чата и тредов Space управляется единой чистой моделью `src/shared/dialog.ts`;
- переводы всех 9 языков проверяются скриптом `pnpm i18n:keys --check` и `renderer/lib/i18n/i18n.test.tsx`;
- политика CSP запрещает inline-стили (`style="..."`) в renderer — прогресс-бары должны рендериться без inline-стилей (через нативный `<progress>` или дискретные Tailwind-классы / SVG-шкалу без `style=`).

## Goals / Non-Goals

**Goals:**
- Безопасно получать `UserQuotaSnapshot` через главный процесс и показывать понятный статус сессионного N-часового окна, недельного лимита и бюджета отдела.
- Обеспечить ясный, нераздражающий UX жёсткого стопа в личном диалоге и треде Space с обратным отсчётом до `resetsAt`, авторазблокировкой и кнопкой ручного обновления статуса.
- Соблюсти строгую CSP без ослабления `src/main/csp.ts` и 100% локализацию на 9 языков с RTL.

**Non-Goals:**
- Управление квотами из десктоп-клиента (настройка, сброс и бонусы остаются в Cortex Admin Console).
- Фоновый поллинг `GET /api/v1/me/quotas` по интервалу в простое (обновление только событийно: при входе, завершении ответа, `quota.exceeded`, открытии поповера, наступлении `resetsAt` и по кнопке «Проверить статус»).

## Decisions

### Решение 1. IPC и жизненный цикл данных квот

- В `src/shared/ipc.ts` добавляется `MAIN_INVOKE["quotas.get"] = z.tuple([])`.
- В `src/main/session/cortex-api.ts` добавляется `getQuotas(token)` → `GET /api/v1/me/quotas` с валидацией `UserQuotaSnapshot` из `@megabrain/contracts/cortex`.
- При HTTP `404` (старый Cortex без модуля квот) `quotas.get` возвращает `null` — индикатор скрывается без ошибок и не мешает работе.
- При получении `quota.exceeded` в `StreamEvent` или `error { code: "quota_exceeded", quota }` в `src/main/core.ts` главный процесс пробрасывает событие в renderer (через существующий `dialog` / `error` поток), а renderer немедленно переходит в заблокированное состояние с `blockedBy = quota` и планирует один фоновый `getQuotas()` для синхронизации всех окон.

### Решение 2. Событие `quota.exceeded` в ленте (`src/shared/dialog.ts`)

- В `DialogItem` добавляется вариант:
  ```ts
  | {
      readonly kind: "quota_exceeded";
      readonly id: string;
      readonly quota: QuotaExceededDetail;
      readonly message?: string;
    }
  ```
- При применении `StreamEvent` с `type === "quota.exceeded"` элемент добавляется в ленту (личного диалога или Space-треда), благодаря чему причина остановки сохраняется после перезагрузки и видна при возврате в тред.

### Решение 3. UI без нарушений CSP (без inline `style=...`)

- `renderer/components/quota-indicator.tsx`:
  - Компактная кнопка-индикатор в нижней части боковой панели (`data-testid="quota-indicator"`), показывающая максимальный процент заполнения среди активных окон (`muted` < 80%, `amber` 80–99%, `destructive` 100%).
  - Прогресс-бары реализуются через нативный HTML-элемент `<progress value={used} max={limit} />` со статическими CSS-правилами в `renderer/app/globals.css` — никаких inline `style={{ width: ... }}`, нулевые нарушения CSP.
  - По клику открывается встроенный поповер (`data-testid="quota-popover"`) со строками:
    1. Сессионное окно (`N` ч): процент, форматированные единицы (`Intl.NumberFormat`), статус «отсчёт с первого запроса» при `resetsAt === null` или локальное время сброса (`Intl.DateTimeFormat`).
    2. Недельный лимит: процент, единицы и локальное время сброса.
    3. Бюджет отдела (если `department` присутствует в `UserQuotaSnapshot`): название отдела, тип окна (сессионное/недельное), процент и `resetsAt`.
    4. Кнопка «Обновить» (`data-testid="quota-refresh"`).
- `renderer/components/quota-exceeded-banner.tsx`:
  - Карточка в ленте (`data-testid="quota-exceeded-card"`) и компактный баннер над композером (`data-testid="quota-lock-banner"`) при `blocked === true`.
  - Композер (в `app.tsx` и `space-thread.tsx`) переводит кнопку отправки в `disabled` до наступления `resetsAt` (по локальному `setTimeout` до `Date.parse(resetsAt) + 1000`, после чего автоматически вызывает `getQuotas()` и снимает блокировку, если `blocked === false`).
  - Кнопка «Проверить статус» позволяет сразу подхватить досрочный сброс окна или бонус, выданный администратором.

## Risks / Trade-offs

- **[Рассинхрон часов клиента и сервера около `resetsAt`]** → При срабатывании локального таймера `resetsAt` клиент не разблокирует композер вслепую, а запрашивает `quotas.get`; если сервер ещё возвращает `blocked: true` (например, часы клиента спешат на 3 секунды), таймер перепланируется с коротким шагом (2–5 с).
- **[Нарушение CSP через динамические `style` на прогресс-барах]** → Исключено использованием `<progress value max>` и статических CSS-классов; проверяется в `test/e2e/token-quotas.e2e.ts` на нулевые нарушения CSP.
