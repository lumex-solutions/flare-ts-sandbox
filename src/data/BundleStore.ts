import { DurableObject } from "cloudflare:workers";
import {
  createWorker,
  installDependencies,
  DurableObjectKVFileSystem,
  InMemoryFileSystem,
} from "@cloudflare/worker-bundler";
import { SINK_MODULE } from "../core/content/sink";
import { BUNDLE_CACHE_MAX, GLOBAL_BUILDS_PER_MIN } from "../core/constants";
import type { BundleError, Diagnostic, DoBuildResult } from "../core/models/bundle";

// The published Flare packages, installed once into the DO's KV filesystem and
// reused by every build. Pinned to the @flare-ts versions verified against this
// runtime (bundle + load + run) before launch.
const FLARE_DEPS = { "@flare-ts/core": "0.1.0", "@flare-ts/lib": "0.1.0" };

const USER_PKG = JSON.stringify({
  name: "flare-sandbox-app",
  main: "src/index.ts",
  dependencies: FLARE_DEPS,
});

/**
 * Owns the bundling for the sandbox. @flare-ts/core and @flare-ts/lib are installed
 * once into a SQLite-KV filesystem (pre-warm), then snapshotted into memory so
 * every build runs entirely in-memory: no per-build KV reads, no per-build flush.
 *
 * Durable Objects bill for wall-clock active duration, so the hot path is kept as
 * short as possible: a source-keyed bundle cache returns repeats instantly without
 * touching the bundler, and the in-memory dependency snapshot removes the hundreds
 * of KV reads esbuild would otherwise make per build.
 */
export class BundleStore extends DurableObject {
  // Serialize the bundler: esbuild-wasm is a single shared instance per isolate,
  // so overlapping createWorker() calls would clash. Cache hits bypass this.
  #queue: Promise<unknown> = Promise.resolve();
  // node_modules read from KV once and held in memory for the isolate's lifetime.
  #depsPromise: Promise<Map<string, string>> | null = null;
  // Compiled bundles keyed by exact source (LRU). Avoids recompiling repeats.
  #cache = new Map<string, DoBuildResult>();
  // Global per-minute compile budget (fixed window).
  #windowStart = 0;
  #windowCount = 0;

  /** Compiles a single-file Flare app. Does not instantiate it. */
  build(source: string): Promise<DoBuildResult> {
    const cached = this.#cache.get(source);
    if (cached) {
      this.#cache.delete(source);
      this.#cache.set(source, cached);
      return Promise.resolve({ ...cached, buildTime: 0, prewarmTime: 0 });
    }
    if (!this.#withinGlobalBudget()) {
      return Promise.resolve({
        ok: false,
        rateLimited: true,
        error: { kind: "runtime", message: "The sandbox is at capacity. Try again in a moment." },
        buildTime: 0,
        prewarmTime: 0,
      });
    }
    const run = () => this.#build(source);
    const result = this.#queue.then(run, run);
    this.#queue = result.catch(() => undefined);
    return result;
  }

  /**
   * The @flare-ts type definitions (.d.ts + package.json) for editor IntelliSense,
   * served from the in-memory dependency snapshot (no KV reads).
   */
  async types(): Promise<Record<string, string>> {
    const deps = await this.#deps();
    const out: Record<string, string> = {};
    for (const [path, content] of deps) {
      const isFlare = path.includes("@flare-ts/core/") || path.includes("@flare-ts/lib/");
      if (isFlare && (path.endsWith(".d.ts") || path.endsWith("package.json"))) {
        out[path] = content;
      }
    }
    return out;
  }

  /** Fixed-window global compile budget across all clients. */
  #withinGlobalBudget(): boolean {
    const now = Date.now();
    if (now - this.#windowStart > 60_000) {
      this.#windowStart = now;
      this.#windowCount = 0;
    }
    if (this.#windowCount >= GLOBAL_BUILDS_PER_MIN) return false;
    this.#windowCount++;
    return true;
  }

  async #build(source: string): Promise<DoBuildResult> {
    const prewarmStart = Date.now();
    const deps = await this.#deps();
    const prewarmTime = Date.now() - prewarmStart;

    // Fresh in-memory FS per build: the dependency snapshot plus the user's files.
    // Cloning the snapshot map keeps the shared copy pristine if the bundler writes.
    const fs = new InMemoryFileSystem(new Map(deps));
    fs.write("package.json", USER_PKG);
    fs.write("src/index.ts", source);
    fs.write("src/sandbox-sink.ts", SINK_MODULE);

    const buildStart = Date.now();
    try {
      const { mainModule, modules, wranglerConfig, warnings } = await createWorker({
        files: fs as never,
        bundle: true,
      });
      const buildTime = Date.now() - buildStart;

      const stringModules: Record<string, string> = {};
      for (const [path, mod] of Object.entries(modules)) {
        stringModules[path] =
          typeof mod === "string" ? mod : String((mod as { js?: string }).js ?? "");
      }

      const result: DoBuildResult = {
        ok: true,
        mainModule,
        modules: stringModules,
        moduleNames: Object.keys(stringModules),
        warnings: warnings ?? [],
        compatibilityDate: wranglerConfig?.compatibilityDate ?? null,
        compatibilityFlags: wranglerConfig?.compatibilityFlags ?? [],
        buildTime,
        prewarmTime,
      };
      this.#remember(source, result);
      return result;
    } catch (e) {
      return {
        ok: false,
        error: mapBundleError(e),
        buildTime: Date.now() - buildStart,
        prewarmTime,
      };
    }
  }

  #remember(source: string, result: DoBuildResult): void {
    this.#cache.set(source, result);
    while (this.#cache.size > BUNDLE_CACHE_MAX) {
      this.#cache.delete(this.#cache.keys().next().value as string);
    }
  }

  /**
   * The node_modules tree, read from KV into memory once per isolate. The memoized
   * promise means concurrent build()/types() callers share one read.
   */
  #deps(): Promise<Map<string, string>> {
    return (this.#depsPromise ??= this.#loadDeps());
  }

  async #loadDeps(): Promise<Map<string, string>> {
    const fs = new DurableObjectKVFileSystem(this.ctx.storage as never);
    await this.#ensurePrewarmed(fs);
    const snapshot = new Map<string, string>();
    for (const path of fs.list("node_modules")) {
      const content = fs.read(path);
      if (content != null) snapshot.set(path, content);
    }
    return snapshot;
  }

  /** Installs @flare-ts into KV once (idempotent). The only path that writes to KV. */
  async #ensurePrewarmed(fs: DurableObjectKVFileSystem): Promise<void> {
    if (fs.read("node_modules/@flare-ts/core/package.json") !== null) return;
    fs.write("package.json", USER_PKG);
    await installDependencies(fs as never);
    await fs.flush();
  }
}

// createWorker does not wrap errors: a compile failure throws an esbuild
// BuildFailure with a non-empty `errors[]`, each carrying a `location` (file,
// 1-based line, 0-based byte column, lineText). Anything else is a plain Error.

interface EsbuildMessage {
  text?: string;
  location?: {
    file?: string;
    line?: number;
    column?: number;
    length?: number;
    lineText?: string;
  } | null;
}

/** esbuild reports `column` as a byte offset into `lineText`; Monaco wants UTF-16. */
function byteColumnToUtf16(lineText: string, byteColumn: number): number {
  const encoder = new TextEncoder();
  let bytes = 0;
  for (let i = 0; i < lineText.length; i++) {
    if (bytes >= byteColumn) return i;
    bytes += encoder.encode(lineText[i]).length;
  }
  return lineText.length;
}

/** Converts a createWorker failure into a {@link BundleError} for the editor. */
function mapBundleError(error: unknown): BundleError {
  const e = error as { errors?: EsbuildMessage[]; message?: string; stack?: string };

  if (Array.isArray(e?.errors) && e.errors.length > 0) {
    return {
      kind: "compile",
      message: e.message ?? "Bundle failed",
      diagnostics: e.errors.map((m): Diagnostic => {
        const loc = m.location ?? undefined;
        const lineText = loc?.lineText ?? "";
        const startCol = loc ? byteColumnToUtf16(lineText, loc.column ?? 0) + 1 : undefined;
        const endCol =
          loc && startCol !== undefined
            ? byteColumnToUtf16(lineText, (loc.column ?? 0) + (loc.length ?? 0)) + 1
            : undefined;
        return {
          message: m.text ?? "Compile error",
          file: loc?.file,
          line: loc?.line,
          column: startCol,
          endColumn: endCol,
          lineText: loc?.lineText,
        };
      }),
    };
  }

  return {
    kind: "runtime",
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  };
}
