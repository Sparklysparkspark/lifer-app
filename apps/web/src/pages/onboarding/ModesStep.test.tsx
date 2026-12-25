// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mode } from "@lifer/shared";

const { default: ModesStep } = await import("./ModesStep");

const found = {
  libraryFolder: "/Volumes/Archive/Lifer",
  bytes: 1,
  clone: true,
  freeBytes: 9,
  remote: false,
  blocked: null,
};
let replies: Record<string, unknown>;
const invoke = vi.fn(async (cmd: string) => replies[cmd] ?? null);

function show(picked: Mode[] = [], broughtOver = false) {
  render(
    <ModesStep
      picked={new Set(picked)}
      onToggle={vi.fn()}
      onContinue={vi.fn()}
      saving={false}
      error={null}
      broughtOver={broughtOver}
    />,
  );
}

beforeEach(() => {
  Object.assign(window, { __TAURI__: { core: { invoke } }, __LIFER_APP__: "beaver" });
  replies = { bring_over_find: found, bring_over_status: { phase: "idle" } };
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  delete (window as { __TAURI__?: unknown }).__TAURI__;
  delete (window as { __LIFER_APP__?: unknown }).__LIFER_APP__;
});

describe("ModesStep", () => {
  it("offers Lifer's library in one quiet line that starts the job once and lets the first run carry on", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Bring your Lifer library over" }));
    expect(await screen.findByText(/in the background/)).toBeTruthy();
    expect(invoke.mock.calls.filter(([c]) => c === "bring_over_start")).toHaveLength(1);
    expect(screen.getByRole("checkbox", { name: /General/ })).toBeTruthy();
  });

  it("has no line without a Lifer library, while one is already coming, or outside Beaver's desktop app", async () => {
    replies.bring_over_find = null;
    show();
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("bring_over_status", undefined));
    expect(screen.queryByRole("button", { name: "Bring your Lifer library over" })).toBeNull();
    cleanup();

    replies = { bring_over_find: found, bring_over_status: { phase: "copying" } };
    show();
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(4));
    expect(screen.queryByRole("button", { name: "Bring your Lifer library over" })).toBeNull();
    cleanup();

    delete (window as { __TAURI__?: unknown }).__TAURI__;
    invoke.mockClear();
    show();
    expect(screen.queryByRole("button", { name: "Bring your Lifer library over" })).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("after a bring-over, opens with the library's modes ticked and asks only about others", () => {
    show(["wildlife"], true);
    expect(screen.getByText("Your Lifer library is here. Add anything else you photograph.")).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /Wildlife/ }).checked).toBe(true);
    expect(screen.queryByRole("button", { name: "Bring your Lifer library over" })).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });
});
