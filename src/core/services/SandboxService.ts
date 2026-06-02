import { FlareService } from "@flare-ts/core";
import { ensurePinnedLine } from "../content/pinned-line";
import { clearLogs, drainLogs } from "../../data/SandboxLogCollector";
import { BUILD_TIMEOUT_MS, RUN_TIMEOUT_MS } from "../constants";
import type { BundleError } from "../models/bundle";
import type { BuildResponse, RequestSpec, RunResponse } from "../models/sandbox";
import { BundleService } from "./BundleService";
import { LoaderService } from "./LoaderService";

/** Orchestrates the build, load, and run loop against a dynamically loaded worker. */
export class SandboxService extends FlareService {
  public static override deps = [BundleService, LoaderService];

  private readonly bundle = this.inject(BundleService);
  private readonly loader = this.inject(LoaderService);

  /**
   * Compiles the source, then instantiates the worker so FlareHost.build() runs,
   * surfacing both bundler/compile errors (with positions) and Flare build() errors.
   *
   * Fetching the pinned graph route forces module evaluation and returns the
   * compiled graph; a thrown error there means the module failed to load.
   */
  async buildAndLoad(rawSource: string): Promise<BuildResponse> {
    const { source, changed } = ensurePinnedLine(rawSource);
    const workerId = await workerIdFor(source);
    const patchedSource = changed ? source : undefined;

    const buildStart = Date.now();
    let built;
    try {
      built = await withTimeout(this.bundle.build(source), BUILD_TIMEOUT_MS, "Build");
    } catch (e) {
      return {
        ok: false,
        workerId,
        patchedSource,
        error: { kind: "runtime", message: e instanceof Error ? e.message : String(e) },
        timing: { prewarmTime: 0, buildTime: Date.now() - buildStart, loadTime: 0 },
      };
    }
    if (!built.ok) {
      return {
        ok: false,
        workerId,
        patchedSource,
        error: built.error,
        rateLimited: built.rateLimited,
        timing: { prewarmTime: built.prewarmTime, buildTime: built.buildTime, loadTime: 0 },
      };
    }

    const loadStart = Date.now();
    const entrypoint = this.loader.entrypoint(workerId, () => this.loader.codeFor(workerId, built));
    let graph: unknown = null;
    try {
      const res = await withTimeout(
        entrypoint.fetch(new Request(`https://flare-sandbox.local${GRAPH_PATH}`)),
        RUN_TIMEOUT_MS,
        "Load",
      );
      if (res.status === 200) {
        try {
          const body = (await res.json()) as { error?: string };
          if (!body.error) graph = body;
        } catch {
          // not our JSON (a middleware short-circuited the route); leave graph null
        }
      }
    } catch (e) {
      return {
        ok: false,
        workerId,
        patchedSource,
        error: {
          kind: "runtime",
          message: e instanceof Error ? e.message : String(e),
          stack: e instanceof Error ? e.stack : undefined,
        },
        timing: {
          prewarmTime: built.prewarmTime,
          buildTime: built.buildTime,
          loadTime: Date.now() - loadStart,
        },
      };
    }

    return {
      ok: true,
      workerId,
      patchedSource,
      bundle: {
        mainModule: built.mainModule as string,
        modules: built.moduleNames ?? [],
        warnings: built.warnings ?? [],
      },
      graph,
      timing: {
        prewarmTime: built.prewarmTime,
        buildTime: built.buildTime,
        loadTime: Date.now() - loadStart,
      },
    };
  }

  /**
   * Proxies a user-crafted request to the loaded worker and returns its response,
   * timing, and the logs captured over the loopback transport.
   *
   * On a Loader cache hit the build is skipped (the warm path); on a miss the
   * factory builds inside the warmup, so that wait is bounded by the build budget.
   */
  async runRequest(rawSource: string, spec: RequestSpec): Promise<RunResponse> {
    const { source, changed } = ensurePinnedLine(rawSource);
    const workerId = await workerIdFor(source);
    const patchedSource = changed ? source : undefined;

    const loadStart = Date.now();
    const entrypoint = this.loader.entrypoint(workerId, async () => {
      const built = await withTimeout(this.bundle.build(source), BUILD_TIMEOUT_MS, "Build");
      if (!built.ok) throw new FactoryBuildError(built.error as BundleError);
      return this.loader.codeFor(workerId, built);
    });
    try {
      const warm = entrypoint.__warmup__?.();
      if (warm) await withTimeout(warm, BUILD_TIMEOUT_MS, "Load");
    } catch (e) {
      if (e instanceof FactoryBuildError) {
        return {
          ok: false,
          workerId,
          patchedSource,
          buildError: e.bundleError,
          logs: [],
          timing: { loadTime: Date.now() - loadStart, runTime: 0 },
        };
      }
      const flareBuildError = asFlareBuildError(e);
      if (flareBuildError) {
        return {
          ok: false,
          workerId,
          patchedSource,
          buildError: flareBuildError,
          logs: [],
          timing: { loadTime: Date.now() - loadStart, runTime: 0 },
        };
      }
    }
    const loadTime = Date.now() - loadStart;

    clearLogs(workerId);
    const request = buildProxyRequest(spec);

    const runStart = Date.now();
    let response: RunResponse["response"];
    let runError: RunResponse["runError"];
    try {
      const res = await withTimeout(entrypoint.fetch(request), RUN_TIMEOUT_MS, "Request");
      const headers: Record<string, string> = {};
      res.headers.forEach((v: string, k: string) => (headers[k] = v));
      response = { status: res.status, headers, body: await res.text() };
    } catch (e) {
      runError = {
        message: e instanceof Error ? e.message : String(e),
        stack: e instanceof Error ? e.stack : undefined,
      };
    }
    const runTime = Date.now() - runStart;

    return {
      ok: !runError,
      workerId,
      patchedSource,
      response,
      runError,
      logs: drainLogs(workerId),
      timing: { loadTime, runTime },
    };
  }
}

/** Route the pinned line registers in the dynamic worker to expose the graph. */
const GRAPH_PATH = "/__sandbox__/graph";

/** Thrown from a Loader factory when compilation fails, so the warm path can report it. */
class FactoryBuildError extends Error {
  constructor(public readonly bundleError: BundleError) {
    super(bundleError.message);
  }
}

class TimeoutError extends Error {}

/** Rejects with a {@link TimeoutError} if `p` has not settled within `ms`. */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new TimeoutError(`${label} exceeded the ${ms / 1000}s sandbox time limit`)),
      ms,
    );
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** SHA-256 of the source, truncated, as a stable per-source worker id. */
async function workerIdFor(source: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
  return `flare-sandbox-${hash}`;
}

/**
 * Distinguishes the expected `__warmup__` rejection (the method does not exist)
 * from a real module-evaluation error such as FlareHost.build() validation.
 *
 * @returns A {@link BundleError} for a real failure, or null for the benign case.
 */
function asFlareBuildError(e: unknown): BundleError | null {
  const message = e instanceof Error ? e.message : String(e);
  if (/__warmup__|is not a function|no such method|Method not found|not callable/i.test(message)) {
    return null;
  }
  return {
    kind: "runtime",
    message,
    stack: e instanceof Error ? e.stack : undefined,
  };
}

/** Translates a {@link RequestSpec} into the Request proxied to the loaded worker. */
function buildProxyRequest(spec: RequestSpec): Request {
  const path = spec.path.startsWith("/") ? spec.path : `/${spec.path}`;
  const method = (spec.method || "GET").toUpperCase();
  const hasBody =
    method !== "GET" && method !== "HEAD" && spec.body != null && spec.body !== "";
  return new Request(`https://flare-sandbox.app${path}`, {
    method,
    headers: spec.headers ?? {},
    body: hasBody ? spec.body : undefined,
  });
}
