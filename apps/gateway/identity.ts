import { SignJWT, jwtVerify } from "jose";
import { randomUUID, createHash, randomBytes } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { z } from "zod";
export class Denied extends Error {
  status: number;
  constructor(status = 401) {
    super();
    this.status = status;
  }
}
export const digest = (s: string) =>
  createHash("sha256").update(s).digest("hex");
export const generateKey = () => "gf_" + randomBytes(32).toString("base64url");
export type Actor = { user: string; org: string; role: "admin" | "developer" };
export async function transaction<T>(
  db: Pool,
  fn: (tx: PoolClient) => Promise<T>,
) {
  const tx = await db.connect();
  try {
    await tx.query("begin");
    const data = await fn(tx);
    await tx.query("commit");
    return data;
  } catch (e) {
    await tx.query("rollback");
    throw e;
  } finally {
    tx.release();
  }
}
export async function audit(
  tx: PoolClient,
  a: Actor,
  action: string,
  resource?: string,
) {
  await tx.query(
    "insert into audit_logs(organization_id,actor_id,action,resource_id) values($1,$2,$3,$4)",
    [a.org, a.user, action, resource],
  );
}
export function identity(db: Pool, secret: string) {
  const key = Buffer.from(
    z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .parse(secret),
    "hex",
  );
  const issuer = "gateflow";
  async function sign(
    user: string,
    family: string,
    kind: string,
    seconds: number,
  ) {
    return new SignJWT({ family })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(user)
      .setIssuer(issuer)
      .setAudience(kind)
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + seconds)
      .sign(key);
  }
  async function decode(token: string, kind: string) {
    try {
      const { payload } = await jwtVerify(token, key, {
        issuer,
        audience: kind,
        algorithms: ["HS256"],
        requiredClaims: ["sub", "family", "exp"],
      });
      return {
        user: z.uuid().parse(payload.sub),
        family: z.uuid().parse(payload.family),
      };
    } catch {
      throw new Denied();
    }
  }
  async function issue(
    tx: PoolClient,
    user: string,
    family: string = randomUUID(),
  ) {
    const refresh = await sign(user, family, "refresh", 604800);
    await tx.query(
      "insert into refresh_tokens(user_id,family_id,token_hash,expires_at) values($1,$2,$3,now()+interval '7 days')",
      [user, family, digest(refresh)],
    );
    return { refresh, accessToken: await sign(user, family, "access", 900) };
  }
  async function rotate(token: string, logout: boolean) {
    const { user, family } = await decode(token, "refresh");
    return transaction(db, async (tx) => {
      await tx.query("select pg_advisory_xact_lock(hashtext($1))", [family]);
      const row = (
        await tx.query(
          "select r.id,r.revoked_at from refresh_tokens r join users u on u.id=r.user_id where u.enabled and r.token_hash=$1 and r.family_id=$2 and r.expires_at>now()",
          [digest(token), family],
        )
      ).rows[0];
      if (!row) throw new Denied();
      await tx.query(
        "update refresh_tokens set revoked_at=now() where family_id=$1 and revoked_at is null",
        [family],
      );
      if (logout || row.revoked_at) return null;
      return issue(tx, user, family);
    });
  }
  async function actor(header?: string): Promise<Actor> {
    if (!header?.startsWith("Bearer ")) throw new Denied();
    const { user, family } = await decode(header.slice(7), "access");
    const row = (
      await db.query(
        `select m.organization_id as org,m.role from organization_members m join users u on u.id=m.user_id join organizations o on o.id=m.organization_id where u.id=$1 and u.enabled and o.slug='local-demo' and exists(select 1 from refresh_tokens where user_id=u.id and family_id=$2 and revoked_at is null and expires_at>now())`,
        [user, family],
      )
    ).rows[0];
    if (!row) throw new Denied();
    return { ...row, user };
  }
  return { issue, rotate, actor };
}
