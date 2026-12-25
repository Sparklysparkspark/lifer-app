import { describe, expect, it } from "vitest";
import type { Subject } from "./catalog.js";
import { judgeKind, judgeSubject } from "./picture.js";

const s = (id: string, name: string, parentId: string) =>
  ({ id, kind: "car", parentId, level: "model", name, synonyms: [], ownerUserId: null }) as Subject;

// Orthonormal axes stand in for CLIP vectors: a photo along an axis matches that prompt only.
const axis = (i: number, n = 8) => Float32Array.from({ length: n }, (_, j) => (j === i ? 1 : 0));
const mix = (...parts: Array<[number, number]>) =>
  Float32Array.from({ length: 8 }, (_, j) => parts.reduce((sum, [i, w]) => sum + (i === j ? w : 0), 0));

describe("judgeKind", () => {
  const vectors = {
    kinds: [
      { kind: "car" as const, vectors: [axis(0), axis(1)] },
      { kind: "aircraft" as const, vectors: [axis(2)] },
      { kind: "train" as const, vectors: [axis(5), axis(6)] },
    ],
    // axis(3) is "a bird in flight".
    other: [axis(3), axis(4)],
  };
  const all = ["car", "aircraft", "boat", "train"] as const;

  it("calls a photo a vehicle only when vehicles take most of the reading", () => {
    expect(judgeKind(axis(2), vectors, all)).toMatchObject({ kind: "aircraft" });
    expect(judgeKind(axis(3), vectors, all)).toBeNull();
    // Split evenly between a car and a bird: not sure enough.
    expect(judgeKind(mix([0, 0.5], [3, 0.5]), vectors, all)).toBeNull();
  });

  it("picks a train over a car when the train leads", () => {
    expect(judgeKind(mix([5, 0.6], [0, 0.4]), vectors, all)).toMatchObject({ kind: "train" });
  });

  it("never returns a kind the user left out, and a left-out train isn't a car", () => {
    expect(judgeKind(axis(5), vectors, ["car", "aircraft"])).toBeNull();
    expect(judgeKind(axis(0), vectors, ["aircraft", "train"])).toBeNull();
    expect(judgeKind(axis(0), vectors, [])).toBeNull();
  });
});

describe("judgeSubject", () => {
  it("names the model when it leads, else the make its models share, else nothing", () => {
    const leaves = [
      ...["a", "b", "d", "e"].map((id, i) => ({ subject: s(id, id, "m1"), vector: axis([0, 1, 3, 4][i]) })),
      { subject: s("c", "C", "m2"), vector: axis(2) },
      { subject: s("f", "F", "m3"), vector: axis(5) },
      { subject: s("g", "G", "m4"), vector: axis(6) },
    ];
    expect(judgeSubject(axis(0), leaves)).toMatchObject({ subjectId: "a" });
    // Alike to all four of make m1's models, so none leads but the make does.
    expect(judgeSubject(mix([0, 0.5], [1, 0.5], [3, 0.5], [4, 0.5]), leaves)).toMatchObject({ subjectId: "m1" });
    // Alike to models of four makes: nothing.
    expect(judgeSubject(mix([0, 0.5], [2, 0.5], [5, 0.5], [6, 0.5]), leaves)).toBeNull();
  });
});
