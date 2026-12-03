import { servicesFor } from "./adapters/composition.js";
import { route, errorResponse, json } from "./http.js";

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      // The reference backend remains deliberately unusable on public hosts.
      if (env.PROTOTYPE_LOCAL_ONLY !== "true" || !["localhost", "127.0.0.1"].includes(url.hostname)) {
        return json({ error: "local_prototype_only" }, 503);
      }
      if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32) return json({ error: "local_secret_required" }, 503);
      return await route(request, servicesFor(env), { origin: env.BETTER_AUTH_URL });
    } catch (error) { return errorResponse(error); }
  },
};
