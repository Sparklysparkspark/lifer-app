import { describe, expect, it, vi } from "vitest";
import { retryWhileHeld, retryWhileHeldSync } from "./retryRename.js";

const coded = (code: string) => Object.assign(new Error(code), { code });

describe("retryWhileHeld", () => {
  it("retries a held file on Windows until it's free", async () => {
    vi.useFakeTimers();
    const fn = vi
      .fn()
      .mockRejectedValueOnce(coded("EPERM"))
      .mockRejectedValueOnce(coded("EBUSY"))
      .mockResolvedValue("ok");
    const done = retryWhileHeld(fn, "win32");
    await vi.runAllTimersAsync();
    await expect(done).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it("gives up after the last wait", async () => {
    vi.useFakeTimers();
    const fn = vi.fn().mockRejectedValue(coded("EACCES"));
    const done = expect(retryWhileHeld(fn, "win32")).rejects.toThrow("EACCES");
    await vi.runAllTimersAsync();
    await done;
    expect(fn).toHaveBeenCalledTimes(7);
    vi.useRealTimers();
  });

  it("fails at once on other systems and for other errors", async () => {
    const held = vi.fn().mockRejectedValue(coded("EPERM"));
    await expect(retryWhileHeld(held, "darwin")).rejects.toThrow("EPERM");
    expect(held).toHaveBeenCalledTimes(1);
    const missing = vi.fn().mockRejectedValue(coded("ENOENT"));
    await expect(retryWhileHeld(missing, "win32")).rejects.toThrow("ENOENT");
    expect(missing).toHaveBeenCalledTimes(1);
  });

  it("retries synchronously too", () => {
    let calls = 0;
    const result = retryWhileHeldSync(() => {
      if (++calls < 3) throw coded("EPERM");
      return "ok";
    }, "win32");
    expect(result).toBe("ok");
    expect(calls).toBe(3);
    expect(() =>
      retryWhileHeldSync(() => {
        throw coded("EPERM");
      }, "linux"),
    ).toThrow("EPERM");
  });
});
