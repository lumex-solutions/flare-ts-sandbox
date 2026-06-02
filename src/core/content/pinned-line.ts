// Keeps the two sandbox-managed lines present in the user's buffer: the
// `./sandbox-sink` import and the `__sandboxSetup(host)` call before build(). Both
// are visible in the editor, so a re-insertion is something the user can see rather
// than an invisible rewrite.

const IMPORT_LINE =
  'import { __sandboxSetup } from "./sandbox-sink"; // sandbox: log transport + compiled-graph (leave this in)';
const SETUP_RE = /__sandboxSetup\s*\(\s*host\s*\)/;
const SETUP_LINE =
  "__sandboxSetup(host); // sandbox: registers the log transport + graph route (leave this in)";

const findBuild = (lines: string[]) => lines.findIndex((l) => /\.\s*build\s*\(/.test(l));

/** Lines from earlier pinned-line schemes that `__sandboxSetup` now subsumes. */
const LEGACY_LINE_RES = [
  /host\s*\.\s*logging\s*\.\s*transport\s*\(\s*__sandboxSink\s*\)/,
  /host\s*\.\s*http\s*\.\s*get\s*\(\s*["']\/__sandbox__\/graph["']/,
  /__captureGraph\s*\(\s*host\s*\)/,
];

/**
 * Ensures the import and the `__sandboxSetup(host)` call are present and correct,
 * both before build().
 *
 * Strips superseded legacy lines first, then inserts the import after the last
 * top-level import and the setup call immediately before build().
 *
 * @returns The source, modified only if a line was missing, and whether it changed.
 */
export function ensurePinnedLine(source: string): { source: string; changed: boolean } {
  let changed = false;
  let lines = source.split("\n");

  const kept = lines.filter((l) => !LEGACY_LINE_RES.some((re) => re.test(l)));
  if (kept.length !== lines.length) {
    lines = kept;
    changed = true;
  }

  const importIdx = lines.findIndex((l) => /from\s*["']\.\/sandbox-sink["']/.test(l));
  const importOk = importIdx !== -1 && /__sandboxSetup/.test(lines[importIdx]);
  if (!importOk) {
    if (importIdx !== -1) lines[importIdx] = IMPORT_LINE;
    else {
      let lastImport = -1;
      for (let i = 0; i < lines.length; i++) if (/^\s*import\b/.test(lines[i])) lastImport = i;
      lines.splice(lastImport + 1, 0, IMPORT_LINE);
    }
    changed = true;
  }

  let s = lines.join("\n");
  if (!SETUP_RE.test(s)) {
    lines = s.split("\n");
    const b = findBuild(lines);
    if (b === -1) lines.push(SETUP_LINE);
    else lines.splice(b, 0, SETUP_LINE);
    changed = true;
    s = lines.join("\n");
  }

  return { source: changed ? s : source, changed };
}
