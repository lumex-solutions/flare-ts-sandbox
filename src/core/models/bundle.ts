// Shapes produced by the bundler and the BundleStore DO.

/** A compile diagnostic mapped from esbuild, positioned for the editor. */
export interface Diagnostic {
  message: string;
  file?: string;
  /** 1-based line, as reported by esbuild. */
  line?: number;
  /** 1-based column in UTF-16 code units (converted from esbuild's byte offset). */
  column?: number;
  endColumn?: number;
  lineText?: string;
}

/** A build failure: a compile error with positions, or any other runtime error. */
export interface BundleError {
  kind: "compile" | "runtime";
  message: string;
  diagnostics?: Diagnostic[];
  stack?: string;
}

/** Result of one compile inside the BundleStore DO. */
export interface DoBuildResult {
  ok: boolean;
  /** Set when the global per-minute compile budget is exhausted (maps to HTTP 429). */
  rateLimited?: boolean;
  mainModule?: string;
  modules?: Record<string, string>;
  /** Module paths only; the compiled code is large, so the API trims to keys. */
  moduleNames?: string[];
  warnings?: string[];
  compatibilityDate?: string | null;
  compatibilityFlags?: string[];
  buildTime: number;
  prewarmTime: number;
  error?: BundleError;
}
