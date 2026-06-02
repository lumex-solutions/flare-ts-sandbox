import { ControllerBase } from "@flare-ts/core";
import { Post } from "@flare-ts/core/decorators";
import { RateLimitService } from "../../core/services/RateLimitService";
import { SandboxService } from "../../core/services/SandboxService";
import type { RequestSpec } from "../../core/models/sandbox";

/** POST /api/run: replay a user-crafted request against the loaded worker. */
export class RunController extends ControllerBase {
  public static override deps = [RateLimitService, SandboxService];
  public static override state = [];

  private readonly limiter = this.inject(RateLimitService);
  private readonly sandbox = this.inject(SandboxService);

  @Post("")
  public async run() {
    const ip = this.ctx.req.headers.get("cf-connecting-ip") ?? "local";
    if (!(await this.limiter.within("run", ip))) {
      return this.tooManyRequests({ error: "Too many requests. Give it a few seconds." });
    }
    const body = (await this.ctx.req.json()) as { source?: string; request?: RequestSpec };
    if (typeof body.source !== "string" || !body.request) {
      return this.badRequest({ error: "source (string) and request required" });
    }
    return this.sandbox.runRequest(body.source, body.request);
  }
}
