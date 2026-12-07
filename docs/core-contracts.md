# Контракты megabrain-core

Схемы протокола клиент↔шлюз и локальных инструментов публикует megabrain-core пакетом `@megabrain/contracts` (Zod 4 + типы TypeScript). Задача 3.1 этого change опирается на него.

```bash
pnpm add https://github.com/plavno-plavno/megabrain-core/releases/download/contracts-v0.1.0/megabrain-contracts-0.1.0.tgz
```

| Что нужно клиенту | Экспорт `@megabrain/contracts` |
|---|---|
| Сообщения клиента и их разбор | `ClientMessage`, `ClientHello`, `UserMessage`, `ApprovalDecision`, `StreamResume`, `DeviceResult` |
| Сообщения сервера | `ServerMessage`, `StreamEvent`, `DeviceCall`, `StreamSnapshot`, `ErrorMessage`, `ErrorCode` |
| Локальные инструменты: аргументы и результаты | `LOCAL_TOOL_SCHEMAS`, `FsReadArgs`, `FsUploadArgs`, `FsUploadResult` и др. |
| Версия протокола | `PROTOCOL_VERSION` (передаётся в `client.hello`) |

Основной вход пакета не использует API Node.js и подходит для renderer'а. Подробное описание протокола — `docs/protocol.md` в megabrain-core (задача 8.9 core). Новые версии пакета выходят выпусками `contracts-v<версия>`.

Решения core, которые клиент должен учесть:

- Файл адресуется парой «открытая папка (`root`, её `id` из `client.hello`) + относительный путь (`path`)».
- В `device.result` для `fs.upload` — только `size` и `sha256`; загрузку в Space подтверждает core.
- На устаревший курсор `stream.resume` шлюз отвечает `stream.snapshot`; после него поток продолжается с курсора из снимка.
- Частичный ответ отменяется сообщением `assistant.reset` с тем же `responseId`.

## Сроки моста локальных инструментов

Согласовано с megabrain-core (их `docs/protocol.md`, раздел «Сроки моста»):

| Значение | Величина |
|---|---|
| Срок ответа на `device.call` (поле `deadline`) | 25 с |
| Таймаут activity очереди `device` на сервере | 30 с, без повторов |
| Сколько клиент хранит результат по `callId` для повторной отправки | Не меньше 120 с |
| Предел размера `device.result` | 512 КБ; больше — сервер отвечает модели ошибкой `too_large` |

Идентификатор вызова имеет вид `harness/{tenant}/{user}#{toolCallId}`; клиент его не разбирает.
