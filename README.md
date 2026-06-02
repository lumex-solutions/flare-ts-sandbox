<div align="center">
  <img src="./public/flare-logo.png" alt="Flare Sandbox" width="260" /><br/><br/>
  <p>Write a single-file Flare app and run it live on Cloudflare Workers, in your browser.</p>
  <a href="https://sandbox.flare-ts.dev/"><img src="https://img.shields.io/badge/Try%20it-sandbox.flare--ts.dev-00f5a0?style=for-the-badge&labelColor=111111" alt="Try the Sandbox" /></a>
</div>

---

The **Flare Sandbox** is a browser playground for [Flare](https://flare-ts.dev). Type a Flare app on the left, send it an HTTP request on the right, and see the response, the timing breakdown, the captured logs, and the compiled service graph. No install, no account.

It is itself a Flare app: the HTTP surface (`/api/build`, `/api/run`, and friends) is a real Flare `HttpArc` running on the same Cloudflare adapter it showcases. That dogfood is the point of the demo.

## How it works

1. You edit TypeScript in the Monaco editor.
2. The worker compiles it with [`@cloudflare/worker-bundler`](https://www.npmjs.com/package/@cloudflare/worker-bundler) against pre-warmed `@flare-ts/*` dependencies.
3. The bundle loads into an isolated [Dynamic Worker](https://developers.cloudflare.com/dynamic-workers/), and your request is proxied to it.
4. Build, load, and run timings come back separately, with logs streamed home over a custom Flare log transport.

Compile errors and `FlareHost.build()` errors are mapped back to the exact editor line.

## Develop

Requires Node.js >= 22 and a Cloudflare account with **Dynamic Worker Loader** access (open beta).

```bash
npm install
npm run dev        # wrangler dev; open the URL it prints
npm run typecheck  # tsc --noEmit
npm run deploy     # wrangler deploy
```

### Layout

| Path | What |
|------|------|
| `src/index.ts` | Composition root: registers services, wires routes |
| `src/core/` | Services, models, and the editor content |
| `src/web-api/` | Controllers and middleware |
| `src/data/` | The BundleStore Durable Object and the log collector |
| `public/` | The editor UI (Monaco, vanilla JS) |

## Links

- **Flare framework and docs:** [flare-ts.dev](https://flare-ts.dev)
- **Source and issues:** [lumex-solutions/flare-ts](https://github.com/lumex-solutions/flare-ts)

## License

[MIT](./LICENSE)
