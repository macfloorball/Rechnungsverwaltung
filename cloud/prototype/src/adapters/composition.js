import { BetterAuthSession, createAuth } from "./better-auth.js";
import { D1Accounts, D1FileRepository, D1RateLimiter, D1SyncRepository } from "./d1.js";
import { R2ObjectStore } from "./r2.js";

// This is the single provider-specific assembly point. Domain and HTTP code
// receive ports rather than env.DB/env.FILES or provider credentials.
export function servicesFor(env) {
  return {
    auth: new BetterAuthSession(createAuth(env)), accounts: new D1Accounts(env.DB),
    sync: new D1SyncRepository(env.DB), files: new D1FileRepository(env.DB),
    limits: new D1RateLimiter(env.DB), objects: new R2ObjectStore(env.FILES),
  };
}
