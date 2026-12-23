import { Pool } from "pg";
import { config } from "../packages/config/index.ts";
import { transaction } from "../apps/gateway/identity.ts";
import { z } from "zod";
const email = z.string().trim().toLowerCase().email().parse(process.argv[2]);
const db = new Pool(config().pg);
try {
  await transaction(db, async (tx) => {
    const m = (
      await tx.query(
        "update organization_members m set role='admin' from users u,organizations o where m.user_id=u.id and o.id=m.organization_id and o.slug='local-demo' and u.enabled and u.email=$1 returning m.user_id,m.organization_id",
        [email],
      )
    ).rows[0];
    if (!m) throw Error("Unknown member");
    await tx.query(
      "update refresh_tokens set revoked_at=now() where user_id=$1 and revoked_at is null",
      [m.user_id],
    );
    await tx.query(
      "insert into audit_logs(organization_id,action,resource_id) values($1,'operator.promote',$2)",
      [m.organization_id, m.user_id],
    );
    console.log("Admin role granted. Sign in again.");
  });
} finally {
  await db.end();
}
