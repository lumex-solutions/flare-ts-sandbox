import { MiddlewareBase } from "@flare-ts/core";
import { TurnstileService } from "../../core/services/TurnstileService";

/**
 * Gates the mutating endpoints behind a valid Turnstile pass.
 *
 * Inert when the gate is disabled. Short-circuits with 401 when enabled and the
 * request carries no valid `x-sandbox-pass`, signalling the client to re-verify.
 */
export class TurnstileMiddleware extends MiddlewareBase {
  public static override deps = [TurnstileService];
  public static override state = [];

  private readonly turnstile = this.inject(TurnstileService);

  public async before() {
    if (!this.turnstile.enabled) return;
    if (await this.turnstile.passValid(this.ctx.req.headers.get("x-sandbox-pass"))) return;
    return this.unauthorized({ error: "Verification required", needsTurnstile: true });
  }
}
