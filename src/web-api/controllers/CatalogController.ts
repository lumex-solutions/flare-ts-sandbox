import { ControllerBase } from "@flare-ts/core";
import { Get } from "@flare-ts/core/decorators";
import { BundleService } from "../../core/services/BundleService";
import { CatalogService } from "../../core/services/CatalogService";
import { TurnstileService } from "../../core/services/TurnstileService";

/** Read-only editor catalog: starter, examples, sink source, type defs, client config. */
export class CatalogController extends ControllerBase {
  public static override deps = [CatalogService, BundleService, TurnstileService];
  public static override state = [];

  private readonly catalog = this.inject(CatalogService);
  private readonly bundles = this.inject(BundleService);
  private readonly turnstile = this.inject(TurnstileService);

  @Get("/starter")
  public starter() {
    return { source: this.catalog.starter() };
  }

  @Get("/examples")
  public examples() {
    return { examples: this.catalog.examples() };
  }

  @Get("/sink")
  public sink() {
    return { source: this.catalog.sink() };
  }

  @Get("/types")
  public async types() {
    return { files: await this.bundles.types() };
  }

  @Get("/config")
  public clientConfig() {
    return { turnstile: this.turnstile.siteKey };
  }
}
