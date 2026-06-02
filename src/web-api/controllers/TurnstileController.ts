import { ControllerBase } from "@flare-ts/core";
import { Post } from "@flare-ts/core/decorators";
import { TurnstileService } from "../../core/services/TurnstileService";

/** POST /api/turnstile: exchange a solved widget token for a short-lived pass. */
export class TurnstileController extends ControllerBase {
  public static override deps = [TurnstileService];
  public static override state = [];

  private readonly turnstile = this.inject(TurnstileService);

  @Post("")
  public async exchange() {
    if (!this.turnstile.enabled) return { pass: null, disabled: true };
    const { token } = (await this.ctx.req.json()) as { token?: string };
    const ip = this.ctx.req.headers.get("cf-connecting-ip") ?? "local";
    if (!token || !(await this.turnstile.verify(token, ip))) {
      return this.forbidden({ error: "Turnstile verification failed" });
    }
    return { pass: await this.turnstile.issuePass() };
  }
}
