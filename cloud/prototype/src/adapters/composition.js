import { BetterAuthSession, createAuth } from "./better-auth.js";
import { D1Accounts, D1RateLimiter, D1SyncRepository } from "./d1.js";
import { R2ObjectStore } from "./r2.js";
import { D1AuthRateLimiter, D1Invitations, D1Registrations } from "./invitations.js";
import { D1PasswordResets } from "./password-resets.js";
import { D1FileReservations } from "./d1-file-reservations.js";
import { D1FileTransfers } from "./d1-file-transfers.js";
import { FileTransfers } from "../domain/file-transfers.js";
import { D1FileLifecycle } from "./d1-file-lifecycle.js";
import { D1FileBindings } from "./d1-file-bindings.js";
import { FileBindings } from "../domain/file-bindings.js";
import { D1StagingExpiry } from "./d1-staging-expiry.js";
import { D1GenerationRotation } from "./d1-generation-rotation.js";
import { D1GenerationPurge } from "./d1-generation-purge.js";
import { GenerationPurge } from "../domain/generation-purge.js";
import { D1Imports } from "./d1-imports.js";
import { Imports } from "../domain/imports.js";
import { D1ImportValidation } from "./d1-import-validation.js";
import { ImportValidation } from "../domain/import-validation.js";
import { D1ImportEntities } from "./d1-import-entities.js";
import { ImportEntities } from "../domain/import-entities.js";
import { D1ImportGraph } from "./d1-import-graph.js";
import { ImportGraph } from "../domain/import-graph.js";

// This is the single provider-specific assembly point. Domain and HTTP code
// receive ports rather than env.DB/env.FILES or provider credentials.
export function servicesFor(env) {
  const fileReservations=new D1FileReservations(env.DB);
  const objects=new R2ObjectStore(env.FILES);
  const transferRepository=new D1FileTransfers(env.DB);
  const fileTransfers=new FileTransfers({transfers:transferRepository,reservations:fileReservations,objects});
  return {
    auth: new BetterAuthSession(() => createAuth(env)), accounts: new D1Accounts(env.DB),
    sync: new D1SyncRepository(env.DB),
    limits: new D1RateLimiter(env.DB), objects,
    fileReservations,fileLifecycle:new D1FileLifecycle(env.DB),fileTransfers,
    fileBindings:new FileBindings({bindings:new D1FileBindings(env.DB),metadata:transferRepository,transfers:fileTransfers}),
    stagingExpiry:new D1StagingExpiry(env.DB),
    generationRotation:new D1GenerationRotation(env.DB),
    generationPurge:new GenerationPurge({repository:new D1GenerationPurge(env.DB),objects}),
    imports:new Imports(new D1Imports(env.DB)),
    importValidation:new ImportValidation(new D1ImportValidation(env.DB)),
    importEntities:new ImportEntities(new D1ImportEntities(env.DB)),
    importGraph:new ImportGraph(new D1ImportGraph(env.DB)),
    invitations: new D1Invitations(env.DB), registrations: new D1Registrations(env.DB, env.REGISTRATION_HMAC_SECRET),
    authLimits: new D1AuthRateLimiter(env.DB, env.REGISTRATION_HMAC_SECRET),
    passwordResets: new D1PasswordResets(env.DB, env.REGISTRATION_HMAC_SECRET),
  };
}
