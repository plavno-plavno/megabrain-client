# Test Plan

План проверки change `thread-notifications-and-receipts` в `megabrain-client`.

## Уровни тестов

| Уровень | Что проверяет | Инструменты |
|---|---|---|
| Модульные и Main (М) | `DialogState` (`sending -> sent -> read`, `seq`, `otherReadWatermark`), `ClientCore` (`spaces.unreadSync`, `thread.activity` + OS notification + `onClick` navigate, `thread.read_watermark`), контракты `ipc.ts` и синхроничность `docs/architecture.md` | Vitest (`src/main/thread-notifications.test.ts`, `src/shared/ipc.test.ts`, `src/shared/architecture-doc.test.ts`) |
| Компонентные (К) | Рендер `✓` / `✓✓` и времени, клик-поповер «Просмотрено», живые бейджи `SpacesNav` и `SpaceWorkspace`, цикл `notifyMode`, разделитель непрочитанных, кнопки `↓ N`/`@`, дебаунс `threads.markRead` по условиям фокуса/viewport | Vitest + Testing Library (`renderer/components/thread-notifications.test.tsx`) |
| Сборка и покрытие (С) | `pnpm typecheck`, `pnpm lint`, `pnpm test`, `MB_CHANGE=thread-notifications-and-receipts pnpm coverage:scenarios`, `pnpm build` | CLI проверки |

## Исполнители

- Автотесты разрабатываются в рамках `tasks.md` 1.2 и 3.3; сборка и прогон на живом стенде с двумя аккаунтами выполняются перед завершением этапа.

## Матрица трассировки

| Требование | Сценариев | Уровень | Задачи |
|---|---|---|---|
| Подтверждение отправки по серверному seq и статусы прочтения в треде | 2 | М, К | 2.1, 3.2 |
| Живые счётчики непрочитанных по тредам и Space с синхронизацией | 2 | М, К | 2.1, 3.1 |
| Умный скролл, разделитель и 4-условный детектор прочтения во viewport | 1 | К | 3.2 |
| OS-уведомления с коалесценцией и переходом по клику в тред | 1 | М | 2.2 |

## Ручные проверки

| Сценарий | Почему не автотест | Как проверяется |
|---|---|---|
| Нативный баннер ОС и системный док-бейдж Electron на рабочем столе | Системный демон уведомлений Linux/macOS/Windows отображает баннер вне DOM | На стенде отправить сообщение с другого пользователя при свёрнутом окне, проверить бейдж дока и переход в тред по клику баннера |

## Сквозные сценарии

| Сценарий | Наблюдаемый результат |
|---|---|
| E2E-NOTIF-1. Полный цикл Telegram-уведомлений на живом стенде | Коллега присылает сообщение -> появляется OS-уведомление и счётчики треда/Space -> клик открывает тред у разделителя -> через 400 ms счётчики обнуляются, а у автора появляется `✓✓` и работает «Просмотрено» |

## Критерии приёмки

1. Все задачи в `tasks.md` выполнены и отмечены `[x]`.
2. `pnpm typecheck && pnpm lint && pnpm test && pnpm build` проходят с кодом `0`.
3. `MB_CHANGE=thread-notifications-and-receipts pnpm coverage:scenarios` проходит на 100%.

## Данные и стенды

- Локальный живой стенд `megabrain-core` + `megabrain-cortex` + `megabrain-client` (`operator@megabrain.local` / `employee@acme.local`).
