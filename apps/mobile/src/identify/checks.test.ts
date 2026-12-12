import { describe, expect, it } from "vitest";
import { migratedDb } from "../store/testDb";
import { HubError, HubUnreachable } from "../sync/hubApi";
import { keepMine, loadChecks, reconcileChecks, rememberCheck, toBase64, vectorText } from "./checks";

const pending = { vectors: ["AA=="], modelVersion: "m1", takenAt: null, lat: null, lon: null };
const top = (scientific_name: string, confident: boolean) => ({
  suggestions: [
    { id: scientific_name, scientific_name, common_name: null, score: 0.9, source: "reference_photo", confident },
  ],
});

describe("recent checks", () => {
  it("encodes like Buffer, and a vector as little-endian float16", () => {
    for (const s of ["", "a", "ab", "abc", "hello!"])
      expect(toBase64(new TextEncoder().encode(s))).toBe(Buffer.from(s).toString("base64"));
    expect(Buffer.from(vectorText([1, -2]), "base64")).toEqual(Buffer.from([0x00, 0x3c, 0x00, 0xc0]));
  });

  it("a choice for the same photo keeps its pending hub check and replaces the provisional entry", async () => {
    const db = await migratedDb();
    await rememberCheck(db, { scientificName: "A a", photoUri: "p1", provisional: true, pending });
    await rememberCheck(db, { scientificName: "B b", photoUri: null });
    await rememberCheck(db, { scientificName: "C c", photoUri: "p1" });
    const list = await loadChecks(db);
    expect(list.map((c) => [c.scientificName, c.photoUri, c.provisional ?? false, !!c.pending])).toEqual([
      ["C c", "p1", false, true],
      ["B b", null, false, false],
    ]);
  });

  it("the hub replaces a provisional suggestion, never a chosen species, and notes only a confident disagreement", async () => {
    const db = await migratedDb();
    await rememberCheck(db, { scientificName: "Mine sure", photoUri: "p4", pending });
    await rememberCheck(db, { scientificName: "Mine unsure", photoUri: "p3", pending });
    await rememberCheck(db, { scientificName: "Mine", photoUri: "p2", pending });
    await rememberCheck(db, { scientificName: "Phone pick", photoUri: "p1", provisional: true, pending });
    const replies: Record<string, ReturnType<typeof top>> = {
      p1: top("Hub pick", false),
      p2: top("Mine", true),
      p3: top("Other", false),
      p4: top("Other", true),
    };
    const api = { post: async <T>(_p: string, _body: unknown) => replies[["p1", "p2", "p3", "p4"][calls++]] as T };
    let calls = 0;
    expect(await reconcileChecks(db, api)).toBe(4);
    const by = new Map((await loadChecks(db)).map((c) => [c.photoUri, c]));
    expect(by.get("p1")).toMatchObject({ scientificName: "Hub pick", provisional: true });
    expect(by.get("p2")?.hubSuggests ?? null).toBeNull();
    expect(by.get("p3")).toMatchObject({ scientificName: "Mine unsure" });
    expect(by.get("p3")?.hubSuggests ?? null).toBeNull();
    expect(by.get("p4")).toMatchObject({ scientificName: "Mine sure", hubSuggests: "Other" });
    expect([...by.values()].every((c) => !c.pending)).toBe(true);
    await keepMine(db, "p4", "Mine sure");
    expect((await loadChecks(db)).find((c) => c.photoUri === "p4")?.hubSuggests).toBeNull();
  });

  it("another model drops the wait; an unreachable or older hub keeps it for the next sync", async () => {
    const db = await migratedDb();
    await rememberCheck(db, { scientificName: "A", photoUri: "p1", provisional: true, pending });
    const fail = (e: Error) => ({ post: async () => Promise.reject(e) });
    expect(await reconcileChecks(db, fail(new HubUnreachable()))).toBe(0);
    expect(await reconcileChecks(db, fail(new HubError(404)))).toBe(0);
    expect(await reconcileChecks(db, fail(new HubError(503)))).toBe(0);
    expect(await reconcileChecks(db, fail(new HubError(429)))).toBe(0);
    expect(await reconcileChecks(db, fail(new HubError(502)))).toBe(0);
    expect((await loadChecks(db))[0].pending).toBeTruthy();
    expect(await reconcileChecks(db, fail(new HubError(409)))).toBe(1);
    expect((await loadChecks(db))[0]).toMatchObject({ scientificName: "A" });
    expect((await loadChecks(db))[0].pending).toBeUndefined();
  });
});
