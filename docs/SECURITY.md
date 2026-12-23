# Local trust boundary

Use on a trusted local host only. Redis accepts unauthenticated local connections. Separate Docker networks isolate storage and quotas from demo services. PostgreSQL uses a privileged migration job and a runtime login without schema ownership. Runtime grants still trust gateway code. PostgreSQL row-level security is not configured.

Passwords use Argon2id with 19 MiB memory, two iterations and one lane. Access JWTs expire after 15 minutes. Refresh JWTs rotate on use with a seven-day lifetime. Signing uses an environment-generated secret shared by replicas. Validation pins HS256, issuer and audience. Live membership and session checks enforce logout. Replaying a valid retired refresh token revokes its family. API keys use 32 random bytes and only digests and short display prefixes are persisted. Keep .env out of source control and backups shared with others.

Mutating control requests require JSON and a custom header. No cross-origin permissions are granted. Refresh cookies are HttpOnly, SameSite Strict and scoped to the auth path. Local HTTP defaults to COOKIE_SECURE=false. HTTPS deployments require true, trusted ingress, hardened Redis and secret management. Do not run untrusted applications on the same host. Cookies are not isolated by port.

Registration is open in one demo organization without email verification, MFA or recovery. IP throttling may group multiple clients behind Docker NAT. Management changes and registrations are audited. Login attempts and all session events are not currently retained in the audit table. The sample public routes remain accessible. Never place private records in demo responses.
