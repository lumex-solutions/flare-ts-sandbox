import { FlareService } from "@flare-ts/core";
import { STARTER } from "../content/starter";
import { EXAMPLES } from "../content/examples";
import { SINK_MODULE } from "../content/sink";
import { ensurePinnedLine } from "../content/pinned-line";

/** Serves the editor's catalog: the starter buffer, examples, and the sink source. */
export class CatalogService extends FlareService {
  public static override deps = [];

  /** The initial editor buffer with the pinned lines applied. */
  starter(): string {
    return pin(STARTER);
  }

  /** The example gallery, each example's source pinned. */
  examples(): Array<(typeof EXAMPLES)[number]> {
    return EXAMPLES.map((e) => ({ ...e, source: pin(e.source) }));
  }

  /** The injected sandbox-sink module source, shown read-only in the editor. */
  sink(): string {
    return SINK_MODULE;
  }
}

const pin = (source: string): string => ensurePinnedLine(source).source;
