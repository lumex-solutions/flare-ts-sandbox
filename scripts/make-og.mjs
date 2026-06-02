// Generates public/og.png (1200x630) for link-sharing previews.
// Run: node scripts/make-og.mjs
import sharp from "sharp";

const MINT = "#2ae5a0";

// Flame mark, lifted from public/flare-mark.svg (viewBox 0 0 40 48, translate 2 0).
const ROWS = {
  0: [12],
  6: [12, 18],
  12: [6, 12, 18, 24],
  18: [6, 12, 18, 24],
  24: [0, 6, 12, 18, 24, 30],
  30: [0, 6, 12, 18, 24, 30],
  36: [0, 6, 12, 18, 24, 30],
  42: [6, 12, 18, 24],
};
const S = 7, TX = 96, TY = 150;
let flame = "";
for (const [y, xs] of Object.entries(ROWS)) {
  for (const x of xs) {
    flame += `<rect x="${(x + 2) * S + TX}" y="${Number(y) * S + TY}" width="${6 * S}" height="${6 * S}"/>`;
  }
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#0a0d0e"/>
  <rect width="1200" height="6" fill="${MINT}"/>
  <g fill="${MINT}">${flame}</g>
  <text x="470" y="300" font-family="Segoe UI, Arial, sans-serif" font-size="98" font-weight="800" fill="#fafafa">Flare Sandbox</text>
  <text x="473" y="372" font-family="Segoe UI, Arial, sans-serif" font-size="40" fill="${MINT}">Run a Flare app in your browser.</text>
  <text x="473" y="428" font-family="Segoe UI, Arial, sans-serif" font-size="34" fill="#a8aeb4">No install &#183; live on Cloudflare</text>
  <text x="473" y="545" font-family="Consolas, monospace" font-size="26" fill="#7a8088">host.http.get("/", () =&gt; new FlareResponse(200, ...))</text>
</svg>`;

await sharp(Buffer.from(svg)).png().toFile(new URL("../public/og.png", import.meta.url).pathname.replace(/^\//, ""));
console.log("wrote public/og.png");
