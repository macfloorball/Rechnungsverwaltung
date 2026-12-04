import { env } from "cloudflare:workers";
import { D1Invitations } from "../src/adapters/invitations.js";

// Synthetic local operator fixture, never an HTTP bootstrap or signup bypass.
export const invitation = options => new D1Invitations(env.DB).create({ expiresInSeconds: 3600, targetEmail: null, ...options });
export async function register(send, { name, email, password }) {
  const invite = await invitation({ targetEmail: email });
  return send("/api/v1/registrations", { registrationId: crypto.randomUUID(), invitationCode: invite.code, name, email, password });
}
