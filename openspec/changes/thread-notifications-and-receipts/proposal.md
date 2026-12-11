# Proposal

## Why

В десктоп-клиенте `megabrain-client` сейчас нет по-настоящему живых счётчиков пропущенных сообщений в тредах Space, `SpacesNav` показывает статический `unreadCount` (без реакции на новые реплики и прочтение), статус `"sent"` у отправленного сообщения ставится преждевременно в момент записи в WebSocket, лента треда жёстко скроллится вниз при каждом событии, а клик по OS-уведомлению не открывает нужный тред (спецификация [megabrain-thread-notifications-spec.md](file:///mnt/sata/negabrain/megabrain-thread-notifications-spec.md) §2.2, §8).

## What Changes

- **Контракты и IPC (`src/shared/`, `src/preload/preload.ts`, `docs/architecture.md`):**
  - Расширение `ThreadSummary`, `ThreadMessageEvent`, `DialogItem`, `DialogState`, `SessionView` (`userId`) и `UiEvent` событиями `unread.snapshot`, `thread.activity`, `thread.read_watermark`, `navigate`.
  - Новые IPC-методы `spaces.unreadSync`, `threads.markRead`, `threads.readers`, `threads.setNotifyMode` и `ui.setActiveView` (с синхронным обновлением `docs/architecture.md`).
- **Оркестрация и OS-уведомления (`src/main/core.ts`, `src/main/spaces.ts`, `src/main/main.ts`):**
  - Для сообщений в тредах Space статус `"sent"` (`✓`) ставится только по серверному подтверждению `seq` (а не синхронно при записи в сокет).
  - Живой расчёт `unreadBySpace` (с синхронизацией при реконнекте), коалесценция всплесков desktop-уведомлений с режимами `all | mentions | muted`, док-бейдж `app.setBadgeCount` и передача `onClick` в `Notification` для перехода прямо в Space и тред.
- **UI тредов, умный скролл и галочки (`renderer/components/`):**
  - В `SpacesNav` и списке тредов `SpaceWorkspace`: живые счётчики пропущенных, индикатор `@` и переключатель режима уведомлений на треде.
  - В `SpaceThreadView`: иконки статуса (`⏱` / `✓` / `✓✓`), время сообщения `it.ts`, ленивый поповер «Просмотрено» по клику на `✓✓`, разделитель «Непрочитанные сообщения», кнопки `↓ N` и `@`, а также 4-условный детектор прочтения во viewport с дебаунсом `400 ms`.

### Что отложено на следующие этапы

- Отдельный промежуточный статус «доставлено на устройство до открытия» (`last_delivered_seq`) отложен в пользу трёхступенчатой модели Telegram (`⏱ → ✓ → ✓✓`), описанной в спецификации §5.4.

## Capabilities

### New Capabilities

- `thread-notifications-and-receipts`: счётчики непрочитанных сообщений и `@упоминаний` по тредам и Space, подтверждение отправки/прочтения (`⏱ / ✓ / ✓✓`) по `Top-2 Watermark`, умный скролл с дебаунсом viewport-прочтения и anti-fatigue OS-уведомления с переходом по клику.

### Modified Capabilities

<!-- Новая capability дополняет collaborative-spaces-ui без изменения личного чата и изоляции локальных папок. -->

## Impact

- Затронутые файлы: `src/shared/spaces.ts`, `src/shared/space-files.ts`, `src/shared/dialog.ts`, `src/shared/ui.ts`, `src/shared/ipc.ts`, `src/preload/preload.ts`, `docs/architecture.md`, `renderer/lib/api.ts`, `src/main/spaces.ts`, `src/main/core.ts`, `src/main/main.ts`, `renderer/components/app.tsx`, `renderer/components/spaces-nav.tsx`, `renderer/components/space-workspace.tsx`, `renderer/components/space-thread.tsx`.
