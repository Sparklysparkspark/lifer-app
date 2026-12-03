import { describe, expect, it } from "vitest";
import { CALLBACK_PAGE_CSP, callbackPage } from "./callbackPage.js";

describe("callbackPage", () => {
  it("draws success and failure with the title escaped", () => {
    const ok = callbackPage(true, "Connected <to> iNaturalist", "fine");
    expect(ok).toContain('class="ok"');
    expect(ok).toContain('role="status"');
    expect(ok).toContain("<h1>Connected &lt;to&gt; iNaturalist</h1>");
    const fail = callbackPage(false, "Not connected", "nope");
    expect(fail).toContain('class="fail"');
    expect(fail).toContain('role="alert"');
  });

  it("follows the system theme and loads nothing but this origin's logo", () => {
    const html = callbackPage(true, "t", "m");
    expect(html).toContain("prefers-color-scheme:dark");
    expect(html).not.toMatch(/<script|https?:\/\//);
    expect(CALLBACK_PAGE_CSP).toContain("default-src 'none'");
    expect(CALLBACK_PAGE_CSP).not.toContain("script-src");
  });
});
