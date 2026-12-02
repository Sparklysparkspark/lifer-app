import { describe, expect, it } from "vitest";
import { createMatchQueue, type Pace } from "./matchQueue";

// Each job settles when the test says so, so order and concurrency can be read step by step.
function harness(pace: Pace | null = "normal") {
  const log: string[] = [];
  const pending = new Map<string, () => void>();
  const job = (name: string) =>
    new Promise<void>((resolve) => {
      log.push(name);
      pending.set(name, resolve);
    });
  const queue = createMatchQueue<number>({
    order: (k) => k,
    quick: (k) => job(`q${k}`),
    match: (k) => job(`m${k}`).then(() => pace),
  });
  const settle = async (name: string) => {
    pending.get(name)!();
    pending.delete(name);
    await new Promise((r) => setTimeout(r, 0));
  };
  return { queue, log, pending, settle };
}

describe("createMatchQueue", () => {
  it("checks every photo quickly before matching, then matches top-down", async () => {
    const { queue, log, settle } = harness();
    queue.add([3, 1, 2]);
    expect(log).toEqual(["q1", "q2", "q3"]);
    await settle("q1");
    await settle("q2");
    expect(log).toEqual(["q1", "q2", "q3"]);
    await settle("q3");
    // One at a time until the API says the machine is quick enough for two.
    expect(log).toEqual(["q1", "q2", "q3", "m1"]);
    await settle("m1");
    expect(log.slice(4)).toEqual(["m2", "m3"]);
  });

  it("matches the rows on screen first, even before the rest have had their quick check", async () => {
    const { queue, log, settle } = harness();
    queue.show([5]);
    queue.add([0, 1, 2, 3, 4, 5]);
    expect(log).toEqual(["q5", "q0", "q1", "q2"]);
    await settle("q5");
    expect(log).toContain("m5");
    expect(log.filter((l) => l.startsWith("m"))).toEqual(["m5"]);
  });

  it("stays at one match at a time when the API reports a slow machine", async () => {
    const { queue, log, pending, settle } = harness("slow");
    queue.add([0, 1, 2]);
    for (const k of [0, 1, 2]) await settle(`q${k}`);
    await settle("m0");
    expect([...pending.keys()]).toEqual(["m1"]);
    expect(log.at(-1)).toBe("m1");
  });

  it("only matches as far ahead of the screen as it's told, then follows a scroll", async () => {
    const log: string[] = [];
    const queue = createMatchQueue<number>({
      order: (k) => k,
      quick: async (k) => void log.push(`q${k}`),
      match: async (k) => (log.push(`m${k}`), "normal"),
      ahead: 2,
    });
    queue.show([0]);
    queue.add([0, 1, 2, 3, 4, 5, 6]);
    await new Promise((r) => setTimeout(r, 10));
    expect(log.filter((l) => l.startsWith("m"))).toEqual(["m0", "m1", "m2"]);
    queue.show([4]);
    await new Promise((r) => setTimeout(r, 10));
    expect(log.filter((l) => l.startsWith("m"))).toEqual(["m0", "m1", "m2", "m4", "m3", "m5", "m6"]);
  });

  it("starts nothing while paused or once stopped", async () => {
    const { queue, log, settle } = harness();
    queue.add([0, 1, 2, 3, 4, 5]);
    queue.pause();
    for (const k of [0, 1, 2, 3]) await settle(`q${k}`);
    expect(log).toEqual(["q0", "q1", "q2", "q3"]);
    queue.resume();
    expect(log).toEqual(["q0", "q1", "q2", "q3", "q4", "q5"]);
    queue.stop();
    await settle("q4");
    await settle("q5");
    expect(log.some((l) => l.startsWith("m"))).toBe(false);
  });

  it("drops removed photos and resolves idle once everything settles", async () => {
    const { queue, log, settle } = harness();
    queue.add([0, 1]);
    queue.remove([1]);
    let idle = false;
    void queue.idle().then(() => (idle = true));
    await settle("q0");
    await settle("q1");
    await settle("m0");
    expect(log).not.toContain("m1");
    expect(idle).toBe(true);
  });
});
