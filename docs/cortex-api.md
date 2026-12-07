# API megabrain-cortex для десктоп-клиента

Спеки cortex (`stage-1-first-launch`: `identity-access`, `device-registry`) задают поведение входа, регистрации устройства, политики и профиля, но не HTTP-адреса и поля. Ниже — то, что реализует клиент и mock-cortex (`test/mocks/mock-cortex.ts`). Сверено с реализацией megabrain-cortex 2026-12-07 (коммит `0b81697`, тесты `test/e2e/identity.e2e-spec.ts` и `devices.e2e-spec.ts` в cortex): пользовательский API cortex — под префиксом `/api`, OAuth — без него. Расхождения правятся в `src/main/session/cortex-api.ts`.

Базовый адрес cortex задаёт установка (`MB_CORTEX_URL`). Клиент OIDC: `megabrain-desktop`, публичный, без секрета; возврат — схема приложения `megabrain://auth/callback` (слушающего порта у клиента нет, спека `gateway-connection`).

| Шаг | Запрос | Ответ |
|---|---|---|
| Вход (браузер) | `GET /oauth/authorize?response_type=code&client_id=megabrain-desktop&redirect_uri=megabrain://auth/callback&scope=openid&state=…&code_challenge=…&code_challenge_method=S256` | Переход через SSO организации и возврат `megabrain://auth/callback?code=…&state=…` или `?error=access_denied&error_description=…` |
| Код → токен пользователя | `POST /oauth/token` `{grant_type:"authorization_code", code, code_verifier, redirect_uri, client_id}` | `{access_token, refresh_token, expires_in, user:{id, tenant, email}}` — токен без устройства |
| Регистрация устройства | `POST /api/v1/me/devices` (Bearer токен пользователя) `{deviceId, name, platform}` | `200 {device:{deviceId, status}, session:{access_token, refresh_token, expires_in}, policy}`; `403 {code:"device_revoked"}`; `409 {code:"device_conflict"}` (чужой `deviceId`); `400` — неполные данные |
| Обновление токена | `POST /oauth/token` `{grant_type:"refresh_token", refresh_token, device_id, client_id}` | `{access_token, refresh_token, expires_in, policy}`; `401` — сессия отозвана; `403 {code:"device_revoked"}` |
| Профиль: каналы уведомлений | `GET /api/v1/me/notifications` | `{email: string \| null, phone: string \| null, channel: "email" \| "whatsapp"}`; `email: null` — адреса нет: без номера уведомления приходят только в клиент |
| | `PUT /api/v1/me/notifications` `{phone, channel}` | `200` — сохранённые значения; `422 {code:"invalid_phone", message}` |

Политика устройства: `{allowRoots: boolean, allowWrite: boolean, uploadFileTypes: string[]}` (расширения без точки, нижний регистр; `["*"]` — любые). Приходит в ответе регистрации и обновления токена (cortex, «Выдача политики клиенту»), в токене её нет.

Сессионный токен с claim `device_id` клиент передаёт шлюзу megabrain-core в заголовке `Authorization: Bearer` (протокол core, `docs/core-contracts.md`).
