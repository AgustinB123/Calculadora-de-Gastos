import { adminHandle } from "@/admin/http";
import { listUsers } from "@/admin/service";
import { json } from "@/auth/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Lista todas las cuentas. Solo administradores. */
export async function GET(request: Request) {
  return adminHandle(request, { mutating: false }, async ({ db }) => json({ users: await listUsers(db) }));
}
