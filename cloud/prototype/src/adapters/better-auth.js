import { betterAuth } from "better-auth";

export function createAuth(env) {
  return betterAuth({
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: [env.BETTER_AUTH_URL],
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12, maxPasswordLength: 128 },
    session: { cookieCache: { enabled: false } },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    logger: { disabled: true },
  });
}

export class BetterAuthSession {
  constructor(auth) { this.auth = auth; }
  async authenticate(request) {
    const session = await this.auth.api.getSession({ headers: request.headers });
    return session ? { subject: session.user.id } : null;
  }
  handle(request) { return this.auth.handler(request); }
}
