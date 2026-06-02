// Request/response shapes exchanged between the browser client and the sandbox.
import type { LogRecord } from "@flare-ts/core";
import type { BundleError } from "./bundle";

/** A user-crafted HTTP request to replay against the loaded worker. */
export interface RequestSpec {
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}

/** Outcome of POST /api/build: compile + instantiate, with timings and the graph. */
export interface BuildResponse {
  ok: boolean;
  workerId: string;
  /** Present when the pinned line was re-inserted, so the editor can sync. */
  patchedSource?: string;
  bundle?: { mainModule: string; modules: string[]; warnings: string[] };
  /** Compiled-graph snapshot from FlareHost.build(), if the route returned one. */
  graph?: unknown;
  error?: BundleError;
  /** Global compile budget exhausted; the controller maps this to HTTP 429. */
  rateLimited?: boolean;
  timing: { prewarmTime: number; buildTime: number; loadTime: number };
}

/** Outcome of POST /api/run: the proxied response, captured logs, and timings. */
export interface RunResponse {
  ok: boolean;
  workerId: string;
  patchedSource?: string;
  buildError?: BundleError;
  response?: { status: number; headers: Record<string, string>; body: string };
  runError?: { message: string; stack?: string };
  logs: LogRecord[];
  timing: { loadTime: number; runTime: number };
}
