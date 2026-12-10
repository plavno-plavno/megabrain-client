# Proposal

## Why

Сейчас `megabrain-client` поддерживает только одиночную работу сотрудника с личным `HarnessWorkflow` и личным файловым пространством (`inbox/`, `docs/`, `artifacts/`). Командам нужна единая среда, где коллеги обсуждают задачи в общих тредах, обмениваются документами с сохранением авторства и совместно запускают агентов и MCP-подключения из реестра пространства (концепт spaces 1, 3, 7). Без поддержки совместных пространств в десктоп-клиенте невозможно выполнить сквозной сценарий «Q4 Key Account Launch — Romashka» и перевести этап 1 Collaborative Spaces в пилот.

## What Changes

- **IPC и контракты (`src/shared/ipc.ts`, `src/preload/preload.ts`):** расширение каналов `space.*`, `conversations.*` / `threads.*` и `dialog.send` необязательным `spaceId` (и `threadId`), добавление каналов `spaces.*` (`spaces.list`, `spaces.create`, `spaces.get`, `spaces.members.*`, `spaces.roster.*`, `spaces.subscribe`, `spaces.unsubscribe`), `threads.*` (`threads.list`, `threads.create`, `threads.switch`) и `artifacts.pin` с сохранением строгой Zod-валидации и проверки относительных путей `/^(inbox|docs|artifacts)\//` (концепт spaces 5.3, 7.2).
- **Мультипотоковое состояние в main и shared (`src/main/core.ts`, `src/shared/dialog.ts`, `src/main/gateway/cursor-store.ts`):** хранение `DialogState` и курсоров раздельно по `streamKey` (личный harness и подписанные треды пространств), управление подписками `space.subscribe` / `space.unsubscribe` и сохранение атрибуции `author: { kind, id, name, agentVersion? }` в сообщениях и событиях потока (концепт spaces 5.3, 7.2).
- **Навигация и рабочий экран пространства (`renderer/components/`):** сохранение личной секции (`Диалог`, `Файлы`, `Папки`, `Журнал`, `Уведомления`) без изменений; добавление списка пространств и модального окна `+ Новое пространство` в боковую панель, подменю пространства (`Треды`, `Файлы и ресурсы`, `Агенты и MCP`, `Участники`), многопользовательской ленты треда с карточками людей и агентов, человеко-ориентированной переписки без вызова LLM и автодополнения `@agent` из реестра пространства (концепт spaces 7.1, 7.2).
- **Совместный браузер `Файлы и ресурсы` (`renderer/components/space-files.tsx`, `src/main/space-files.ts`):** отображение `author.user` рядом с `author.agent`, операции загрузки, открытия, сохранения и удаления в контексте `spaceId`, а также ролевой контроль UI-действий по `spaceRole` (`viewer` работает строго в режиме только чтения) (концепт spaces 4.2, 6.2, 7.2).
- **Окно согласования (`src/main/approvals.ts`, `renderer/components/approval.tsx`):** отображение контекста совместного запуска (`Пространство`, `Тред`, `Инициатор`) при запросе подтверждения инструмента пространства (концепт spaces 6.4, 7.2).

Отложено на следующие этапы (фазы 2–3, концепт spaces 10):

- **Фаза 2 — режим `Compare`:** параллельный веерный запуск нескольких агентов (`compareAgents`) и сравнение их ответов в ленте рядом друг с другом.
- **Фаза 2 — доска `Pinned Outcomes`:** отдельная вкладка/панель закреплённых итоговых артефактов в интерфейсе (на этапе 1 закладывается только IPC-контракт `artifacts.pin` для совместимости).
- **Фаза 2 — выбор файлов `@file`:** автодополнение и вставка ссылок на файлы пространства (`docs/`, `inbox/`, `artifacts/`) прямо из поля ввода.
- **Фаза 2 — предупреждение `steered`:** баннер «Коллеги подключились к этому ходу» (`othersJoinedTurn`) в ленте и окне согласования.
- **Фаза 2 — общие знания:** интерфейс общих `Collections` (векторный индекс) и `Datasets` пространства.
- **Фаза 3 — масштаб и автономность:** сервисные агенты по расписанию и событиям (`WatchWorkflow`), публикация артефактов между пространствами, legal hold и экспорт аудита в SIEM.

## Capabilities

### New Capabilities

- `collaborative-spaces-ui`: многопользовательские совместные пространства в десктоп-клиенте — строгие IPC-контракты с `spaceId`, мультипотоковое состояние и курсоры по `streamKey`, навигация и интерфейс тредов с `@agent`, совместные файлы с авторством и ролевым доступом, а также контекст пространства в окне согласования.

### Modified Capabilities

Нет: `openspec list --specs` показывает отсутствие зафиксированных спецификаций в `openspec/specs/`.

## Impact

- **Модули клиента:** `src/shared/ipc.ts`, `src/shared/dialog.ts`, `src/shared/ui.ts`, `src/shared/space-files.ts`, `src/shared/conversations.ts`, `src/preload/preload.ts`, `src/main/core.ts`, `src/main/main.ts`, `src/main/gateway/connection.ts`, `src/main/gateway/cursor-store.ts`, `src/main/space-files.ts`, `src/main/space-actions.ts`, `src/main/conversations.ts`, `src/main/approvals.ts`, `renderer/lib/api.ts`, `renderer/components/app.tsx`, `renderer/components/space-files.tsx`, `renderer/components/approval.tsx`, новые компоненты пространств в `renderer/components/`.
- **Зависимость от `megabrain-core`:** расширение протокола `megabrain.v1` и `@megabrain/contracts` (`space.subscribe`, `space.unsubscribe`, `threads.*`, `files.*` и `user.message` с `spaceId`/`threadId`/`mentions`, `author` в `ShownMessage`/`StreamEvent`, `spaceId`/`threadId`/`initiatedBy` в `approval.request`), маршрутизация через `StreamHub` по `streamKey`, `SpaceThreadWorkflow`.
- **Зависимость от `megabrain-cortex`:** REST/RPC API управления пространствами, участниками и реестром (`Space`, `SpaceMember`, `SpaceAgent`, `SpaceConnection`) с проверкой пересечения прав и передачей `spaceRole` клиента.
- **Безопасность и документация:** сохранение изоляции локальных папок (`fs.*` никогда не вызываются для запусков в пространстве), неизменность запрета произвольных путей в IPC, обновление `docs/architecture.md` (проверяется тестом `src/shared/architecture-doc.test.ts`).
