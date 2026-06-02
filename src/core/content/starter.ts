// The default editor buffer: a minimal Flare-on-Cloudflare app. The two pinned
// `// sandbox:` lines are real source that compiles, so editor error positions map
// 1:1 to the user's lines. See ./pinned-line for how they are kept in place.

/** Source the editor loads on first paint. */
export const STARTER = `import { FlareHost, FlareResponse } from "@flare-ts/core";
import { cf } from "@flare-ts/core/cloudflare";
import { __sandboxSetup } from "./sandbox-sink"; // sandbox: log transport + compiled-graph (leave this in)

const host = new FlareHost(cf);

host.http.get("/", () => new FlareResponse(200, { message: "Hello from Flare on Cloudflare 🔥" }));

host.http.get("/logs", () => {
  host.logger.info("you hit the /logs route");
  host.logger.warn("logs that flow through Flare's logger stream to the panel →");
  return new FlareResponse(200, { logged: true });
});

__sandboxSetup(host); // sandbox: registers the log transport + graph route (leave this in)

const app = host.build();
export default app.export();
`;
