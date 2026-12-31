import { json } from "./http";
import { clearedSessionCookie, sessionCookie } from "./session";
import type { AuthConfig } from "./config";
import type { AuthFailure, AuthSuccess } from "./service";

export function respond(config: AuthConfig, result: AuthSuccess | AuthFailure): Response {
  if (result.ok) {
    return json({ user: { email: result.user.email, role: result.user.role, displayName: result.user.displayName }, claimedLegacy: result.claimedLegacy === true }, 200, {
      "Set-Cookie": sessionCookie(config, result.token, result.maxAge),
    });
  }
  const { status, ...rest } = result;
  const body: Record<string, unknown> = { ...rest };
  delete body.ok;
  return json(body, status, status === 429 && "retryAfter" in result ? { "Retry-After": String(result.retryAfter) } : {});
}
export { clearedSessionCookie };
