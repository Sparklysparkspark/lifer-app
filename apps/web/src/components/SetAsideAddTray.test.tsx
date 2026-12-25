// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn(async () => ({ ok: true }));
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...(a as [])) },
}));
const modes = vi.hoisted(() => ({ on: ["wildlife", "general"] }));
vi.mock("../hooks/useModes", () => ({ useModes: () => modes.on }));

const { default: SetAsideAddTray } = await import("./SetAsideAddTray");

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SetAsideAddTray", () => {
  it("shows photos being added with their progress, and Cancel stops the job", async () => {
    get.mockResolvedValue({ running: true, left: 7, added: 3, error: null });
    render(<SetAsideAddTray />);
    const tray = await screen.findByRole("status", { name: "Adding left-out photos" });
    expect(tray.textContent).toContain("3 of 10");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(post).toHaveBeenCalledWith("/library/set-aside/add-as-general/cancel", {});
  });

  it("asks nothing in a Lifer with only Wildlife", () => {
    modes.on = ["wildlife"];
    render(<SetAsideAddTray />);
    expect(get).not.toHaveBeenCalled();
    modes.on = ["wildlife", "general"];
  });
});
