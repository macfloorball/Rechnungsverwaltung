import { fail } from "./protocol.js";

// Ports are ordinary objects. No Cloudflare bindings or provider-specific SQL
// enter these services or the HTTP router.
export async function principalFor(request, { auth, accounts }) {
  const identity = await auth.authenticate(request);
  if (!identity) fail(401, "unauthorized");
  const principal = await accounts.resolve(identity.subject);
  if (!principal || !principal.active) fail(403, "account_inactive");
  return { accountId: principal.id, subject: identity.subject, admin: principal.admin === true };
}

