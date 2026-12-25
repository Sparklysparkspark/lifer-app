// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// The picture vector backfill fills in every mode's photos, not only Wildlife's.
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
});
// No model in tests: only this test's own display files get a vector, so other tests' rows are left alone.
vi.mock("@lifer/core/species/embeddings.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isInferenceStuck: () => false,
  photoVector: async (_kind: string, image: { path: string }) => {
    if (!image.path.startsWith("/picture-vector-backfill/")) throw new Error("not this test's photo");
    const v = new Float32Array(768);
    v[0] = 1;
    return v;
  },
}));

const url = process.env.TEST_DATABASE_URL;
const USER = "abcdabcd-0000-4000-8000-000000000e01";
const SPECIES = "abcdabcd-0000-4000-8000-000000000e0a";

describe.skipIf(!url)("runPictureVectorBackfill", () => {
  let db: pg.Pool;
  const ids: Record<string, string> = {};

  async function cleanup() {
    await db.query(`DELETE FROM captures_all WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
  }

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(
      `INSERT INTO users (id, email, password_hash, modes) VALUES ($1, 'picture-vectors@test', 'x', '{general,vehicles}')`,
      [USER],
    );
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class)
       VALUES ($1, 920901, 'Testus vectoris', 'Vector Bird', 'aves')`,
      [SPECIES],
    );
    for (const mode of ["general", "vehicles", "wildlife"]) {
      const c = await db.query<{ id: string }>(
        `INSERT INTO captures_all (user_id, domain, species_id, fingerprint) VALUES ($1, $2, $3, $4) RETURNING id`,
        [USER, mode, mode === "wildlife" ? SPECIES : null, `picture-vector-backfill-${mode}`],
      );
      const p = await db.query<{ id: string }>(
        `INSERT INTO photos (capture_id, display_path, thumb_path) VALUES ($1, $2, '/nowhere/t.webp') RETURNING id`,
        [c.rows[0].id, `/picture-vector-backfill/${mode}.webp`],
      );
      await db.query(`UPDATE captures_all SET current_photo_id = $1 WHERE id = $2`, [p.rows[0].id, c.rows[0].id]);
      ids[mode] = c.rows[0].id;
    }
  });

  afterAll(async () => {
    if (db) {
      await cleanup();
      await db.end();
    }
    const { pool } = await import("@lifer/core/db.js");
    await pool.end();
  });

  it("gives a General, Vehicles and Wildlife capture with no vector one", async () => {
    const { runPictureVectorBackfill } = await import("./embeddingBackfill.js");
    await runPictureVectorBackfill();
    const stored = await db.query<{ capture_id: string }>(
      `SELECT capture_id FROM capture_embeddings WHERE capture_id = ANY($1)`,
      [Object.values(ids)],
    );
    expect(stored.rows.map((r) => r.capture_id).sort()).toEqual(Object.values(ids).sort());
  });
});
