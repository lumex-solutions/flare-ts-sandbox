// Worker bindings for the sandbox. Every type used here (WorkerLoader, RateLimit,
// DurableObjectNamespace, Fetcher) is global from @cloudflare/workers-types, so
// only the binding names are declared. The Cloudflare.Env augmentation types
// `import { env } from "cloudflare:workers"` across the app.

export interface WorkerEnv {
  /** Dynamic Worker Loader (2026 beta) that runs the user's compiled app. */
  LOADER: WorkerLoader;
  /** BundleStore Durable Object: compiles apps and pre-warms @flare-ts deps. */
  BUNDLE_STORE: DurableObjectNamespace;
  /** Per-IP rate limiters; optional so local dev (no binding) still runs. */
  BUILD_LIMITER?: RateLimit;
  RUN_LIMITER?: RateLimit;
  /** Comma-separated cross-origin allowlist for /api/*. Unset = no CORS emitted. */
  ALLOWED_ORIGINS?: string;
  /** Static assets (./public), used to serve "/" with absolute og tags. */
  ASSETS: Fetcher;
  /** Turnstile bot-gate. Both unset = disabled. SECRET must be a Worker secret. */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
}

export type Env = WorkerEnv;

declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {}
  }
}
