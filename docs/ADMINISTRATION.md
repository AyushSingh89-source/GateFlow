# Phase 6 administration

The base URL is http://127.0.0.1:8080/control/v1. The distributed profile also accepts port 8081. Run `node scripts/init.mjs` before upgrading, then rebuild Compose. The migration job creates the restricted runtime role and seeds the local-demo organization. No account has a default password.

## Local setup

Register a developer. Use a fresh password unique to this local demo. The following PowerShell example prompts without putting the password into command history.

```powershell
$base = 'http://127.0.0.1:8080/control/v1'
$headers = @{ 'X-GateFlow' = '1' }
$credential = Get-Credential -Message 'Choose your demo email and a password of 12 to 128 characters'
$payload = @{email=$credential.UserName;password=$credential.GetNetworkCredential().Password} | ConvertTo-Json
Invoke-RestMethod "$base/auth/register" -Method Post -Headers $headers -ContentType application/json -Body $payload
```

Only after verifying the registration succeeded for your own account, grant the administrator role from the project directory. This operator command revokes that user's current sessions and records the change. Registration does not verify email ownership. Never promote a pre-existing account solely on the basis of the email.

```powershell
pnpm exec tsx scripts/promote.ts $credential.UserName
$login = Invoke-RestMethod "$base/auth/login" -Method Post -Headers $headers -ContentType application/json -Body $payload -SessionVariable session
Remove-Variable payload,credential
$headers.Authorization = "Bearer $($login.accessToken)"
$route = Invoke-RestMethod "$base/routes" -Method Post -Headers $headers -ContentType application/json -Body '{"prefix":"/api/v1/team-orders","method":"GET","service":"orders","auth":"either"}'
$issued = Invoke-RestMethod "$base/keys" -Method Post -Headers $headers -ContentType application/json -Body (@{routes=@($route.id);days=7} | ConvertTo-Json)
Invoke-RestMethod 'http://127.0.0.1:8080/api/v1/team-orders' -Headers @{'X-API-Key'=$issued.key}
```

## Endpoints

Send JSON and X-GateFlow set to 1 on every mutation, including DELETE. Use an empty JSON object for operations without input. Control requests use access tokens in Authorization with the Bearer scheme. API keys never authorize administration.

| Method and path       | Caller         | Behavior                                                                                     |
| --------------------- | -------------- | -------------------------------------------------------------------------------------------- |
| POST /auth/register   | Public         | email and password, developer only                                                           |
| POST /auth/login      | Public         | accessToken and HttpOnly refresh cookie                                                      |
| POST /auth/refresh    | Refresh cookie | Replace both tokens. Serialize refresh calls to avoid replay revocation                      |
| POST /auth/logout     | Refresh cookie | Revoke session family and clear cookie                                                       |
| GET /me               | Member         | Current user, organization and role                                                          |
| GET /routes           | Member         | Managed route definitions                                                                    |
| POST /routes          | Admin          | Unique prefix and method, registered service, auth mode and optional timeout in milliseconds |
| PATCH /routes/:id     | Admin          | Change enabled, auth or timeout. Disable to retire                                           |
| GET /keys             | Member         | Own metadata, all organization keys for admins                                               |
| POST /keys            | Member         | Array of 1–50 route IDs under routes, optional days from 1 to 365                            |
| POST /keys/:id/rotate | Owner or admin | Replace atomically, copying grants, owner and expiry                                         |
| DELETE /keys/:id      | Owner or admin | Revoke immediately for subsequent requests                                                   |
| GET /audit?offset=0   | Admin          | 50 latest changes per page                                                                   |

## Semantics

Managed prefixes match a whole first segment after /api/v1 and its descendants. The complete path is forwarded. Only users, products and orders are allowed service names. Original public demo prefixes remain reserved and cannot be used for protected data. Managed aliases illustrate access control against the same diagnostic services. They bypass the response cache. JWT mode accepts any enabled local-demo member. Key mode requires a valid X-API-Key with an explicit grant. Either permits one credential type. Developers may issue their own keys for any enabled key-capable route in this demo organization. No finer user entitlement model exists.

Gateway replicas read managed routes and identity state from PostgreSQL per request. This adds latency and dependency on PostgreSQL but makes committed changes visible on the next lookup. Already admitted requests may complete. Usage counts include successfully authenticated calls even if quota later denies admission. The default policy adds organization, user and API key token buckets of 300, 60 and 30 per minute when the corresponding identity is present. RATE_POLICIES overrides the entire list. Pool, cache and quota settings still use environment configuration.

For the distributed test run, set TEST_REPLICA=yes before pnpm test. The control test creates random temporary users and routes, exercises both listeners and removes its fixtures. The local configuration version advances. Repeated authentication attempts share a 30-per-minute IP limit.
