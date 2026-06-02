// Cloudflare Turnstile bot-gate. The widget is solved once in the browser; the
// token is exchanged here (server-side siteverify) for a short-lived signed pass
// that the client sends with each /api/build|run. Tokens are single-use, so the
// pass is what actually gates the API. Inert unless TURNSTILE_SECRET is set.
import { FlareService } from "@flare-ts/core";
import { env } from "cloudflare:workers";
import { PASS_TTL_MS } from "../constants";

/** Verifies Turnstile tokens and issues short-lived signed passes for the API. */
export class TurnstileService extends FlareService {
  public static override deps = [];

  private get secret(): string {
    return env.TURNSTILE_SECRET ?? "";
  }

  /** True once TURNSTILE_SECRET is configured; the gate is inert otherwise. */
  get enabled(): boolean {
    return Boolean(this.secret);
  }

  /** Public site key for the client widget, or null when the gate is disabled. */
  get siteKey(): string | null {
    return env.TURNSTILE_SITE_KEY || null;
  }

  /** Verifies a solved token against Cloudflare's siteverify endpoint. */
  async verify(token: string, ip: string): Promise<boolean> {
    const form = new FormData();
    form.append("secret", this.secret);
    form.append("response", token);
    if (ip && ip !== "local") form.append("remoteip", ip);
    try {
      const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST",
        body: form,
      });
      const data = (await res.json()) as { success?: boolean };
      return data.success === true;
    } catch {
      return false;
    }
  }

  /** Issues a signed `${exp}.${hmac}` pass (HMAC-SHA256 over the expiry). */
  async issuePass(): Promise<string> {
    const exp = String(Date.now() + PASS_TTL_MS);
    const sig = await crypto.subtle.sign("HMAC", await hmacKey(this.secret), enc.encode(exp));
    return `${exp}.${b64url(sig)}`;
  }

  /** Validates a pass: well-formed, unexpired, and signature matches (constant-time). */
  async passValid(pass: string | null): Promise<boolean> {
    if (!pass) return false;
    const dot = pass.indexOf(".");
    if (dot < 1) return false;
    const exp = pass.slice(0, dot);
    const sig = pass.slice(dot + 1);
    const expNum = Number(exp);
    if (!Number.isFinite(expNum) || Date.now() > expNum) return false;
    const expected = b64url(await crypto.subtle.sign("HMAC", await hmacKey(this.secret), enc.encode(exp)));
    if (expected.length !== sig.length) return false;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
    return diff === 0;
  }
}

const enc = new TextEncoder();

function b64url(buf: ArrayBuffer): string {
  let s = "";
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
}
