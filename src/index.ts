// Composition root. The sandbox's HTTP surface is itself a Flare app (the dogfood):
// services are registered on the host and injected into controllers. The Durable
// Object and the loopback log collector are plain Cloudflare class exports, reached
// via env bindings, because Flare does not model them.
import { FlareHost } from "@flare-ts/core";
import { cf } from "@flare-ts/core/cloudflare";
import { env } from "cloudflare:workers";
import { BundleService } from "./core/services/BundleService";
import { LoaderService } from "./core/services/LoaderService";
import { SandboxService } from "./core/services/SandboxService";
import { TurnstileService } from "./core/services/TurnstileService";
import { RateLimitService } from "./core/services/RateLimitService";
import { CatalogService } from "./core/services/CatalogService";
import { PageService } from "./core/services/PageService";
import { CatalogController } from "./web-api/controllers/CatalogController";
import { BuildController } from "./web-api/controllers/BuildController";
import { RunController } from "./web-api/controllers/RunController";
import { TurnstileController } from "./web-api/controllers/TurnstileController";
import { TurnstileMiddleware } from "./web-api/middleware/TurnstileMiddleware";

const host = new FlareHost(cf);

// Cloudflare supports scoped services only; there are no singletons.
host.scoped(BundleService);
host.scoped(LoaderService);
host.scoped(SandboxService);
host.scoped(TurnstileService);
host.scoped(RateLimitService);
host.scoped(CatalogService);
host.scoped(PageService);

// CORS for the /api surface. Inert unless ALLOWED_ORIGINS is set, so other sites
// can't drive /api/build|run from a visitor's browser (defense-in-depth with the
// per-IP rate limiter).
const allowedOrigins = (env.ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
  
if (allowedOrigins.length) {
  host.http.cors({ origins: allowedOrigins, headers: ["content-type"], maxAge: 86400 });
}

// Homepage. PageService owns the og:image rewrite and the security headers.
host.http.get("/", { inject: [PageService] }, (ctx, scope) =>
  scope.inject(PageService).render(ctx.req.headers.get("host")),
);

// Read-only catalog and the Turnstile exchange. Never gated: the client needs
// these before it can solve the widget.
host.http.controller("/api", CatalogController);
host.http.controller("/api/turnstile", TurnstileController);

// Mutating endpoints, gated by Turnstile when it is enabled.
host.http.group("/api", (g) => {
  g.use(TurnstileMiddleware);
  g.controller("/build", BuildController);
  g.controller("/run", RunController);
  return g.register();
});

const app = host.build();

// Default export: the Flare app's fetch handler, for "/" and /api/* (run_worker_first).
export default app.export();

// Plain Cloudflare class exports, instantiated by the runtime or reached via env.
export { BundleStore } from "./data/BundleStore";
export { SandboxLogCollector } from "./data/SandboxLogCollector";
