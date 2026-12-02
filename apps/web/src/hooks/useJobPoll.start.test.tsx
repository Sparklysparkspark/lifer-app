// @vitest-environment jsdom
import { render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

const get = vi.fn();
const post = vi.fn();
vi.mock("../api/client", () => ({
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
  ApiError: class ApiError extends Error {},
}));

const { useJobPoll } = await import("./useJobPoll");

describe("useJobPoll start", () => {
  it("polls when started in the same handler that turns polling on", async () => {
    let running = false;
    let finished = false;
    get.mockImplementation(async () => ({ running, result: finished ? "done" : null }));
    // The start answers after the poll that turning polling on makes, as a real request does.
    post.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 30));
      running = true;
      setTimeout(() => {
        running = false;
        finished = true;
      }, 50);
      return { ok: true };
    });
    let click: () => Promise<void> = async () => {};
    let seen: unknown = null;
    function Page() {
      const [on, setOn] = useState(false);
      const job = useJobPoll("/job", { intervalMs: 20, enabled: on });
      seen = on && post.mock.calls.length > 0 && !job.status?.running ? job.status?.result : null;
      click = async () => {
        setOn(true);
        await job.start("/job");
      };
      return null;
    }
    render(<Page />);
    // Outside act(), which would hold the poll that turning polling on makes until the start ends.
    void click();
    await waitFor(() => expect(seen).toBe("done"));
    // Polled after the start, not only the once polling turned on before it.
    expect(get.mock.calls.length).toBeGreaterThan(1);
  });
});
