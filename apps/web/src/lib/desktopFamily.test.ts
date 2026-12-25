// @vitest-environment jsdom
// The desktop family page (apps/desktop/src/family.html and family.js), run in jsdom with the
// shell's invoke faked, since the desktop package has no test runner of its own.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const dir = resolve(__dirname, "../../../desktop/src") + "/";
const html = readFileSync(dir + "family.html", "utf8");
const script = readFileSync(dir + "family.js", "utf8");

const tick = () => new Promise((r) => setTimeout(r, 0));

async function openPage(hash: string, replies: Record<string, (args: unknown) => unknown>) {
  const invoke = vi.fn(async (cmd: string, args?: unknown) => replies[cmd]?.(args) ?? null);
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("<script"));
  window.location.hash = hash;
  Object.assign(window, { __TAURI__: { core: { invoke } }, __LIFER_APP__: "beaver" });
  new Function(script)();
  await tick();
  return invoke;
}

afterEach(() => {
  document.body.innerHTML = "";
  delete (window as { __LIFER_APP__?: string }).__LIFER_APP__;
});

const ID = "2026-12-24 Beaver before bring-over";

describe("desktop family page", () => {
  it("lists the moved app's backups and removes one only after the confirm", async () => {
    let backups = [{ id: ID, label: ID, bytes: 6.2e9, createdAt: 0 }];
    const answers = ["Cancel", "Remove"];
    const invoke = await openPage("other=Lifer&moved=1&gone=0&at=1766534400", {
      library_backups: () => backups,
      "plugin:dialog|message": () => answers.shift(),
      library_backup_remove: () => {
        backups = [];
      },
    });
    expect(document.querySelector("#backups")!.hasAttribute("hidden")).toBe(false);
    const row = document.querySelector("#backup-list li")!;
    expect(row.textContent).toMatch(/^Beaver before the bring-over, .*2026/);
    expect(row.textContent).toContain("6.2 GB");
    const remove = row.querySelector("button")!;

    remove.click();
    await tick();
    expect(invoke).not.toHaveBeenCalledWith("library_backup_remove", expect.anything());

    remove.click();
    await tick();
    await tick();
    expect(invoke).toHaveBeenCalledWith("library_backup_remove", { id: ID });
    expect(document.querySelector("#backups")!.hasAttribute("hidden")).toBe(true);
  });

  it("shows no backups when another app is only open", async () => {
    const invoke = await openPage("other=Lifer", { library_backups: () => [{ id: ID, label: ID, bytes: 1 }] });
    expect(invoke).not.toHaveBeenCalledWith("library_backups", undefined);
    expect(document.querySelector("#backups")!.hasAttribute("hidden")).toBe(true);
  });
});
