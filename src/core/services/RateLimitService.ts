import { FlareService } from "@flare-ts/core";
import { env } from "cloudflare:workers";

/** Per-client rate limits over the Workers Rate Limiting bindings, keyed by IP. */
export class RateLimitService extends FlareService {
  public static override deps = [];

  /**
   * Whether the request is within budget for `kind`.
   *
   * Degrades open when the binding is absent (local dev has no limiter).
   */
  async within(kind: "build" | "run", ip: string): Promise<boolean> {
    const limiter = kind === "build" ? env.BUILD_LIMITER : env.RUN_LIMITER;
    if (!limiter || typeof limiter.limit !== "function") return true;
    const { success } = await limiter.limit({ key: `${kind}:${ip}` });
    return success;
  }
}
