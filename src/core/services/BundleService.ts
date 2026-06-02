import { FlareService } from "@flare-ts/core";
import { env } from "cloudflare:workers";
import type { DoBuildResult } from "../models/bundle";

interface BundleStoreStub {
  build(source: string): Promise<DoBuildResult>;
  types(): Promise<Record<string, string>>;
}

/** Client over the BundleStore Durable Object: compiles apps and serves type defs. */
export class BundleService extends FlareService {
  public static override deps = [];

  private get store(): BundleStoreStub {
    const id = env.BUNDLE_STORE.idFromName("singleton");
    return env.BUNDLE_STORE.get(id) as unknown as BundleStoreStub;
  }

  /** Compiles a single-file Flare app. Does not instantiate it. */
  build(source: string): Promise<DoBuildResult> {
    return this.store.build(source);
  }

  /** The @flare-ts type definitions for editor IntelliSense. */
  types(): Promise<Record<string, string>> {
    return this.store.types();
  }
}
