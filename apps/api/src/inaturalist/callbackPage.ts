// The page the browser shows when iNaturalist sends the user back after sign-in. Self-contained:
// inline styles, Lifer's own logo from this origin, nothing fetched elsewhere.
import { escapeHtml } from "../lib/httpFile.js";

// No scripts at all; only inline styles and this origin's logo.
export const CALLBACK_PAGE_CSP =
  "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// The app's palette (apps/web/src/theme.css), light then dark.
const STYLE = `:root{--canvas:#f6eedc;--surface:#fbf7ee;--line:#e6dcc6;--ink:#242c34;--muted:#5f6b6f;--ok:#68745e;--fail:#be123c;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--canvas:#141516;--surface:#1c1e1f;--line:#34383b;--ink:#eceae5;--muted:#a9aca9;--ok:#b3c0a5;--fail:#fb7185}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:1rem;background:var(--canvas);color:var(--ink);font:15px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
main{width:100%;max-width:26rem;text-align:center}
.logo{display:block;height:2.25rem;width:auto;margin:0 auto 1.5rem}
.card{background:var(--surface);border:1px solid var(--line);border-radius:.75rem;padding:2rem 1.5rem}
.mark{width:3rem;height:3rem;margin:0 auto 1rem;color:var(--ok)}
.fail .mark{color:var(--fail)}
h1{margin:0 0 .5rem;font-size:1.25rem;font-weight:600}
p{margin:0;color:var(--muted);overflow-wrap:anywhere}`;

const CHECK = `<path d="M8 12.5l2.5 2.5 5.5-6"/>`;
const CROSS = `<path d="M9 9l6 6M15 9l-6 6"/>`;

/** `message` is HTML: escape anything from outside (the username) before passing it in. */
export function callbackPage(ok: boolean, title: string, message: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body><main class="${ok ? "ok" : "fail"}">
<picture><source srcset="/branding/wordmark-dark.png" media="(prefers-color-scheme: dark)"><img class="logo" src="/branding/wordmark.png" alt="Lifer"></picture>
<div class="card" role="${ok ? "status" : "alert"}">
<svg class="mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/>${ok ? CHECK : CROSS}</svg>
<h1>${escapeHtml(title)}</h1><p>${message}</p>
</div></main></body></html>`;
}
