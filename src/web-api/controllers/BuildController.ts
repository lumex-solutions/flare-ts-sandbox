import { ControllerBase } from "@flare-ts/core";
import { Post } from "@flare-ts/core/decorators";
import { RateLimitService } from "../../core/services/RateLimitService";
import { SandboxService } from "../../core/services/SandboxService";

/** POST /api/build: compile + instantiate the user's app, surfacing errors inline. */
export class BuildController extends ControllerBase {
  public static override deps = [RateLimitService, SandboxService];
  public static override state = [];

  private readonly limiter = this.inject(RateLimitService);
  private readonly sandbox = this.inject(SandboxService);

  @Post("")
  public async build() {
    const ip = this.ctx.req.headers.get("cf-connecting-ip") ?? "local";
    if (!(await this.limiter.within("build", ip))) {
      return this.tooManyRequests({ error: "Too many builds. Give it a few seconds." });
    }
    const { source } = (await this.ctx.req.json()) as { source?: string };
    if (typeof source !== "string") {
      return this.badRequest({ error: "source (string) required" });
    }
    const result = await this.sandbox.buildAndLoad(source);
    // Global compile budget exhausted maps to 429; otherwise the 200 body carries
    // `ok` so the client renders build errors inline, not as a transport fault.
    if (result.rateLimited) {
      return this.tooManyRequests({ error: result.error?.message ?? "At capacity." });
    }
    return result;
  }
}
