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
  constructor(factory) { this.factory = factory; this.instance = null; }
  getAuth() {
    // betterAuth() immediately starts asynchronous adapter initialization.
    // Do not start it on health/registration routes that never await auth:
    // ending their request could abandon a lazy module import in that context.
    // The adapter itself is request-scoped; no instance crosses I/O contexts.
    return this.instance ??= this.factory();
  }
  async authenticate(request) {
    const session = await this.getAuth().api.getSession({ headers: request.headers });
    return session ? { subject: session.user.id } : null;
  }
  async handle(request) { return await this.getAuth().handler(request); }
}
