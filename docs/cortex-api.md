# API megabrain-cortex для десктоп-клиента

Спеки cortex (`stage-1-first-launch`: `identity-access`, `device-registry`) задают поведение входа, регистрации устройства, политики и профиля, но не HTTP-адреса и поля. Ниже — то, что реализует клиент и mock-cortex (`test/mocks/mock-cortex.ts`). Сверено с реализацией megabrain-cortex 2026-12-07 (коммит `0b81697`, тесты `test/e2e/identity.e2e-spec.ts` и `devices.e2e-spec.ts` в cortex): пользовательский API cortex — под префиксом `/api`, OAuth — без него. Расхождения правятся в `src/main/session/cortex-api.ts`.

Базовый адрес cortex задаёт установка (`MB_CORTEX_URL`). Клиент OIDC: `megabrain-desktop`, публичный, без секрета; возврат — схема приложения `megabrain://auth/callback` (слушающего порта у клиента нет, спека `gateway-connection`).

| Шаг | Запрос | Ответ |
|---|---|---|
| Вход (браузер) | `GET /oauth/authorize?response_type=code&client_id=megabrain-desktop&redirect_uri=megabrain://auth/callback&scope=openid&state=…&code_challenge=…&code_challenge_method=S256` | Переход через SSO организации и возврат `megabrain://auth/callback?code=…&state=…` или `?error=access_denied&error_description=…` |
| Код → токен пользователя | `POST /oauth/token` `{grant_type:"authorization_code", code, code_verifier, redirect_uri, client_id}` | `{access_token, refresh_token, expires_in, user:{id, tenant, email}}` — токен без устройства |
| Регистрация устройства | `POST /api/v1/me/devices` (Bearer токен пользователя) `{deviceId, name, platform}` | `200 {device:{deviceId, status}, session:{access_token, refresh_token, expires_in}, policy}`; `403 {code:"device_revoked"}`; `409 {code:"device_conflict"}` (чужой `deviceId`); `400` — неполные данные |
| Обновление токена | `POST /oauth/token` `{grant_type:"refresh_token", refresh_token, device_id, client_id}` | `{access_token, refresh_token, expires_in, policy}`; `401` — сессия отозвана; `403 {code:"device_revoked"}` |
| Профиль: каналы уведомлений | `GET /api/v1/me/notifications` | `{email: string \| null, phone: string \| null, channel, whatsappAvailable, mailbox: {provider, address, state} \| null, mailProviders: ("google" \| "microsoft")[]}`; `email: null` — адреса нет: без номера и ящика уведомления приходят только в клиент |
| | `PUT /api/v1/me/notifications` `{channel}` | `200` — настройки; новый номер здесь не принимается: `422 {code:"phone_requires_verification"}` |
| Мастер уведомлений (cortex change `notification-setup-wizard`) | `POST /api/v1/me/mailbox/{google\|microsoft}/start` | `{url}` — страница входа у провайдера; `422 provider_unavailable` |
| | `DELETE /api/v1/me/mailbox` | `204` |
| | `POST /api/v1/me/phone/verification` `{phone}` | `201 {verificationId, expiresAt}`; `422 invalid_phone`; `429 too_soon` |
| | `POST /api/v1/me/phone/verification/confirm` `{verificationId, code}` | `200` — настройки; `422 {code:"wrong_code", attemptsLeft}` / `too_many_attempts` / `not_found` |
| | `DELETE /api/v1/me/phone` | `200` — настройки, канал — почта |
| | `POST /api/v1/me/notifications/test` | `202 {queued:true}`; `429 too_soon` |
| Профиль: язык интерфейса | `GET /api/v1/me/settings` | `{language, languages, rtl}` — код языка (`ru`, `en`, `de`, `es`, `sv`, `fi`, `pl`, `ar`, `ur`); переводы — на клиенте |
| | `PUT /api/v1/me/settings` `{language}` | Сохраняет язык текущего пользователя и возвращает обновлённый профиль языка. |

Политика устройства: `{allowRoots: boolean, allowWrite: boolean, uploadFileTypes: string[]}` (расширения без точки, нижний регистр; `["*"]` — любые). Приходит в ответе регистрации и обновления токена (cortex, «Выдача политики клиенту»), в токене её нет.

Сессионный токен с claim `device_id` клиент передаёт шлюзу megabrain-core в заголовке `Authorization: Bearer` (протокол core, `docs/core-contracts.md`).

## Личные сообщения

Настольный клиент и веб-клиент используют POST `/api/v1/direct` с токеном сессии. Параметр `peer` имеет вид `user:42`. Сервис определяет отправителя по сессии. Запросы к диалогам не содержат идентификатора пространства или агента.

| Операция op | Поля | Результат |
|---|---|---|
| `list` | `directory` | `org` и `peers`. При true возвращается весь каталог с аватарами, при false только собеседники с историей и без аватаров |
| `history` | `peer`, необязательный `before` или `after` | До 60 сообщений в хронологическом порядке и признак `more`. Без границ возвращается последняя страница |
| `send` | `peer`, `clientId` (UUID), `text` (1–8000 символов) | `seq` сохранённого сообщения. После потери подтверждения следует повторить исходный UUID |
| `read` | `peer`, `seq` | Подтверждение отметки прочтения. Сервер сохраняет максимальную позицию участника |

Установить миграцию Cortex `1798600000000-DirectMessages` до обновления клиентов. Для тестов PostgreSQL задать `DIRECT_TEST_URL` с адресом тестовой базы в репозитории Cortex и выполнить `npx jest --runInBand src/modules/direct/direct.spec.ts`. Тест создаёт и убирает отдельную схему.
