// @vitest-environment jsdom
// The desktop setup page (apps/desktop/src/picker.html and picker.js), run in jsdom with the
// shell's invoke faked, since the desktop package has no test runner of its own.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const dir = resolve(__dirname, "../../../desktop/src") + "/";
const html = readFileSync(dir + "picker.html", "utf8");
const script = readFileSync(dir + "picker.js", "utf8");

async function openPicker(replies: Record<string, unknown>, app?: string) {
  const invoke = vi.fn(async (cmd: string) => replies[cmd] ?? null);
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("<script"));
  Object.assign(window, {
    __TAURI__: { core: { invoke } },
    __LIFER_APP__: app,
    __LIFER_PLATFORM__: "darwin",
    liferSetup: { choose: vi.fn() },
  });
  new Function(script)();
  await new Promise((r) => setTimeout(r, 0));
  const options = [...document.querySelectorAll<HTMLButtonElement>("#step-choose button.option")].filter(
    (b) => !b.hidden,
  );
  return { invoke, options };
}

afterEach(() => {
  document.body.innerHTML = "";
  delete (window as { __LIFER_APP__?: string }).__LIFER_APP__;
});

const found = {
  libraryFolder: "/Volumes/Archive/Lifer",
  bytes: 1,
  clone: true,
  freeBytes: 9,
  remote: false,
  blocked: null,
};

describe("desktop setup page", () => {
  it("offers Lifer's library first in Beaver, and starts the job once", async () => {
    const { invoke, options } = await openPicker({ bring_over_find: found }, "beaver");
    expect(options.map((b) => b.id)).toEqual(["bring-over", "use-local", "show-server-form"]);
    expect(options[0].textContent).toContain("Bring my Lifer library over");
    expect(options[0].textContent).toContain("/Volumes/Archive/Lifer");
    expect(options[0].textContent).toContain("Your photos stay where they are.");
    options[0].click();
    await new Promise((r) => setTimeout(r, 0));
    expect(invoke.mock.calls.filter(([c]) => c === "bring_over_start")).toHaveLength(1);
    expect(options[0].disabled).toBe(true);
  });

  it("says why when it can't go yet", async () => {
    const { options } = await openPicker({ bring_over_find: { ...found, blocked: "updating" } }, "beaver");
    expect(options[0].disabled).toBe(true);
    expect(options[0].textContent).toContain("Open Lifer once to finish its update");
  });

  it("offers Open Lifer only for blocks that Lifer opening ends", async () => {
    const { invoke } = await openPicker({ bring_over_find: { ...found, blocked: "updating" } }, "beaver");
    const open = document.getElementById("open-other") as HTMLButtonElement;
    expect(open.hidden).toBe(false);
    expect(open.textContent).toBe("Open Lifer");
    open.click();
    expect(invoke).toHaveBeenCalledWith("bring_over_open_other", undefined);

    await openPicker({ bring_over_find: { ...found, blocked: "no-room" } }, "beaver");
    expect(document.getElementById("open-other")!.hidden).toBe(true);
    await openPicker({ bring_over_find: found }, "beaver");
    expect(document.getElementById("open-other")!.hidden).toBe(true);
  });

  it("is today's page without a Lifer library, and in Lifer", async () => {
    expect((await openPicker({ bring_over_find: null }, "beaver")).options.map((b) => b.id)).toEqual([
      "use-local",
      "show-server-form",
    ]);
    const lifer = await openPicker({ bring_over_find: found });
    expect(lifer.options.map((b) => b.id)).toEqual(["use-local", "show-server-form"]);
    expect(lifer.invoke).not.toHaveBeenCalledWith("bring_over_find", undefined);
  });
});
