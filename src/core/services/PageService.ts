import { FlareService } from "@flare-ts/core";
import { env } from "cloudflare:workers";

/** Serves the homepage document with absolute og:image tags and security headers. */
export class PageService extends FlareService {
  public static override deps = [];

  /**
   * Renders index.html for the request's Host, rewriting the relative og:image to an
   * absolute URL so link previews resolve on every platform.
   *
   * The static index.html ships a relative `/og.png`; Slack and Discord resolve it,
   * but Facebook and LinkedIn require an absolute URL. Never blank-500s: on any
   * failure it falls back to the static asset, still carrying the security headers.
   */
  async render(hostHeader: string | null): Promise<Response> {
    const origin = originFromHost(hostHeader ?? "localhost");
    try {
      // /index.html is NOT in run_worker_first, so this hits the static asset.
      const asset = await env.ASSETS.fetch(new Request(`${origin}/index.html`));
      const html = (await asset.text()).replaceAll(
        'content="/og.png"',
        `content="${origin}/og.png"`,
      );
      return new Response(html, {
        headers: { "content-type": "text/html; charset=utf-8", ...SECURITY_HEADERS },
      });
    } catch {
      const res = await env.ASSETS.fetch(new Request(`${origin}/index.html`));
      const headers = new Headers(res.headers);
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
      return new Response(res.body, { status: res.status, headers });
    }
  }
}

// `run_worker_first` routes "/" through the worker, so the static public/_headers
// file does NOT apply to it; these headers must be set here or the page everyone
// loads ships bare. Keep this CSP in sync with public/_headers, which still covers
// direct static hits and the SPA fallback. challenges.cloudflare.com is whitelisted
// for the Turnstile widget; everything else stays 'self'.
const CSP =
  "default-src 'self'; " +
  "script-src 'self' https://cdn.jsdelivr.net https://challenges.cloudflare.com; " +
  "worker-src 'self' blob: data:; " +
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net; " +
  "font-src 'self' https://fonts.gstatic.com https://cdn.jsdelivr.net data:; " +
  "img-src 'self' data:; " +
  "connect-src 'self' https://cdn.jsdelivr.net https://challenges.cloudflare.com; " +
  "frame-src https://challenges.cloudflare.com; " +
  "object-src 'none'; base-uri 'self'; frame-ancestors 'none'";
const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy": CSP,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
};

/**
 * Derives the absolute origin from the Host header.
 *
 * The Host header is attacker-influenceable and is reflected into the og:image meta,
 * so it is restricted to characters valid in an authority; anything else falls back
 * to localhost. http for localhost, https everywhere else.
 */
function originFromHost(host: string): string {
  const safe = /^[A-Za-z0-9.\-:[\]]+$/.test(host) ? host : "localhost";
  const proto = /^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(safe) ? "http" : "https";
  return `${proto}://${safe}`;
}
