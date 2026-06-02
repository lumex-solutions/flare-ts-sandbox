import { FlareService } from "@flare-ts/core";
import { env, exports } from "cloudflare:workers";
import type { DoBuildResult } from "../models/bundle";
import { COMPAT_DATE_FALLBACK, WORKER_CPU_MS } from "../constants";

type LoadedEntrypoint = Fetcher & { __warmup__?: () => Promise<void> };

/** Loads compiled bundles into Dynamic Workers and hands back their entrypoint. */
export class LoaderService extends FlareService {
  public static override deps = [];

  /** Entrypoint for `workerId`, running `factory` only on a Loader cache miss. */
  entrypoint(
    workerId: string,
    factory: () => WorkerLoaderWorkerCode | Promise<WorkerLoaderWorkerCode>,
  ): LoadedEntrypoint {
    return env.LOADER.get(workerId, factory).getEntrypoint() as LoadedEntrypoint;
  }

  /** Loader code (modules, loopback binding, and caps) for a compiled bundle. */
  codeFor(workerId: string, built: DoBuildResult): WorkerLoaderWorkerCode {
    const flags = new Set(built.compatibilityFlags ?? []);
    flags.add("nodejs_compat");
    return {
      mainModule: built.mainModule as string,
      modules: built.modules as Record<string, string>,
      compatibilityDate: built.compatibilityDate ?? COMPAT_DATE_FALLBACK,
      compatibilityFlags: [...flags],
      env: {
        __SANDBOX_LOG: (
          exports as { SandboxLogCollector(o: { props: { workerId: string } }): unknown }
        ).SandboxLogCollector({ props: { workerId } }),
      },
      // No outbound network (blocks SSRF and proxy abuse) and a CPU cap so a runaway
      // handler is killed in roughly 0.5s. cpuMs covers cold-start eval plus
      // host.build(). No subRequests cap: it would throttle the loopback log
      // transport, and egress is already off.
      globalOutbound: null,
      limits: { cpuMs: WORKER_CPU_MS },
    };
  }
}
