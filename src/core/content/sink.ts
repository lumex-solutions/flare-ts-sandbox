// The log-sink module source the sandbox injects into every user bundle as
// src/sandbox-sink.ts. It's a string constant here: the BundleStore DO writes it
// into the in-memory build filesystem and esbuild compiles it alongside the user's
// app, so the two pinned lines in the editor (the import and the __sandboxSetup
// call) resolve to real, shipped code rather than anything faked. Shown read-only
// in the editor's "sandbox-sink.ts" tab via GET /api/sink.

/**
 * Source of the injected sandbox-sink module.
 *
 * Exposes `__sandboxSetup(host)`, which registers a real Flare log transport
 * (forwarding each record over the `env.__SANDBOX_LOG` loopback binding) and a
 * route that returns the compiled graph from `inspectBuild`. Both run inside
 * request handlers, since workerd forbids async I/O at module top level.
 */
export const SINK_MODULE = `// ════════════════════════════════════════════════════════════════════════════
//  sandbox-sink.ts  —  injected by the Flare Sandbox (read-only)
// ════════════════════════════════════════════════════════════════════════════
//
//  Your app on the left imports ONE thing from this file:
//
//      import { __sandboxSetup } from "./sandbox-sink";
//      ...
//      __sandboxSetup(host);   // ← the pinned line, called before host.build()
//
//  This is the whole "sandbox setup phase". The sandbox needs two hooks into your
//  running app — a way to capture logs, and a way to read the compiled graph — and
//  it wires both here, in real Flare, so the demo stays honest. Nothing is faked:
//  this file is bundled with your code and the comments are stripped at build.
//
//  Why a file you import (and not magic)? Because the sandbox runs your app in a
//  separate V8 isolate via Cloudflare's Dynamic Worker Loader. Code inside that
//  isolate can only talk back to the sandbox through bindings handed to it at load
//  time. \`__sandboxSetup(host)\` is where your app opts into those bindings.
// ════════════════════════════════════════════════════════════════════════════

import { CFWLoggerTransport } from "@flare-ts/core";
import type { LogRecord } from "@flare-ts/core";
import { inspectBuild } from "@flare-ts/core/testing";
import { env } from "cloudflare:workers";

// ── 1. Log capture ───────────────────────────────────────────────────────────
// A real Flare log transport. Flare calls write() for every LogRecord that flows
// through host.logger. We forward each record over env.__SANDBOX_LOG — a "loopback"
// binding the sandbox injected into this isolate's env — and the parent forwards it
// to the Logs panel. This is why only logs through Flare's logger are captured:
// raw console.log never reaches a transport. (No Tail Worker required.)
export class __sandboxSink extends CFWLoggerTransport {
  static transportName = "sandbox";
  static deps: never[] = [];
  write(record: LogRecord): void {
    (env as { __SANDBOX_LOG?: { collect(r: LogRecord): void } }).__SANDBOX_LOG?.collect(record);
  }
}

// ── 2. The compiled graph ─────────────────────────────────────────────────────
// inspectBuild() returns the REAL structure FlareHost.build() produced — routes,
// pipelines, service registrations — straight from the framework. We pair it with
// the host's public service getters to read each service's scope and its dependency
// edges (a service token IS its class, so cls.deps lists the classes it injects).
// Nothing here is parsed from your source; it's all the framework's own output.
// A service token is its own class, so we read .name and the static .deps off it.
type ServiceClass = { name?: string; deps?: ReadonlyArray<{ name?: string }> };

function __computeGraph(host: any) {
  const snap = inspectBuild({ host });

  const services: Array<{ name: string; scope: string; deps: string[] }> = [];
  const add = (cls: ServiceClass, scope: string) => {
    services.push({
      name: cls.name || "Service",
      scope,
      deps: (cls.deps ?? []).map((d) => d.name || "?"),
    });
  };
  for (const [token] of host.singletonServices) add(token, "singleton");
  for (const token of host.scopedServices.tokens()) add(token, "scoped");

  const routes = (snap.http.pipelines.length
    ? snap.http.pipelines.map((p) => ({ route: p.route, steps: p.execCount, cors: p.hasCors, score: p.score }))
    : snap.http.routes.map((r) => ({ route: r, steps: 0, cors: false, score: 0 }))
  ).filter((r) => !r.route.startsWith("/__sandbox__"));

  return {
    host: {
      state: snap.host.state,
      runtime: snap.host.runtime,
      lifecycle: snap.host.lifecycle,
      registrations: snap.host.registrations,
      configKeys: Object.keys(snap.host.config),
    },
    routes,
    services,
  };
}

// We expose the graph as a normal Flare route rather than computing it at module
// load. workerd forbids async I/O at the top level of a module, and inspectBuild
// is cleanest to run inside a request. The sandbox simply fetches this route after
// your app loads and hands the JSON to the Graph panel.
function __graphRoute(host: any): Response {
  try {
    return new Response(JSON.stringify(__computeGraph(host)), {
      headers: { "content-type": "application/json" },
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return new Response(JSON.stringify({ error: message }), {
      headers: { "content-type": "application/json" },
    });
  }
}

// ── 3. The setup phase (what the pinned line calls) ───────────────────────────
// One call, run BEFORE host.build(): it registers the log transport and the graph
// route on your host. It must come before build() because Flare snapshots
// transports and compiles routes during build(). Everything here is ordinary Flare
// API (host.logging.transport, host.http.get) — the same calls you'd write
// yourself. The sandbox just keeps this one line pinned so the wiring is always
// present. Delete it and the sandbox re-adds it on the next build.
export function __sandboxSetup(host: any): void {
  host.logging.transport(__sandboxSink);
  host.http.get("/__sandbox__/graph", () => __graphRoute(host));
}
`;
