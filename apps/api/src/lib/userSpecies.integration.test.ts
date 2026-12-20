// Runs only with TEST_DATABASE_URL pointing at a migrated, disposable database.
// markCollected keeps first_collected at the earliest dated photo of a species.
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
const USER = "eeeeeeee-0000-4000-8000-000000000a01";
const SPECIES = "eeeeeeee-0000-4000-8000-000000000a0a";

describe.skipIf(!url)("markCollected", () => {
  let db: pg.Pool;

  async function cleanup() {
    await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
    await db.query(`DELETE FROM users WHERE id = $1`, [USER]);
    await db.query(`DELETE FROM species WHERE id = $1`, [SPECIES]);
  }

  const first = async () =>
    (
      await db.query<{ state: string; first: string | null }>(
        `SELECT state, to_char(first_collected, 'YYYY-MM-DD') AS first FROM user_species WHERE user_id = $1 AND species_id = $2`,
        [USER, SPECIES],
      )
    ).rows[0];

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url });
    await cleanup();
    await db.query(`INSERT INTO users (id, email, password_hash) VALUES ($1, 'mark-collected@test', 'x')`, [USER]);
    await db.query(
      `INSERT INTO species (id, gbif_key, scientific_name, common_name, taxon_class) VALUES ($1, 970901, 'Testus primus', 'First Finch', 'aves')`,
      [SPECIES],
    );
  });

  afterAll(async () => {
    await cleanup();
    await db.end();
  });

  it("dates a species heard before it was photographed, and moves the date earlier, never later", async () => {
    const { markCollected } = await import("./userSpecies.js");
    await db.query(`INSERT INTO user_species (user_id, species_id, state) VALUES ($1, $2, 'seen')`, [USER, SPECIES]);
    await markCollected(db, USER, SPECIES, null, "2024-05-01");
    expect(await first()).toEqual({ state: "collected", first: "2024-05-01" });
    await markCollected(db, USER, SPECIES, null, "2025-01-01");
    expect((await first()).first).toBe("2024-05-01");
    await markCollected(db, USER, SPECIES, null, "2023-02-03");
    expect((await first()).first).toBe("2023-02-03");
    // An undated photo doesn't push the date to today.
    await markCollected(db, USER, SPECIES, null, null);
    expect((await first()).first).toBe("2023-02-03");
  });

  it("keeps the camera's day in a zone behind UTC", async () => {
    const { markCollected } = await import("./userSpecies.js");
    const tz = process.env.TZ;
    process.env.TZ = "America/Denver";
    try {
      await db.query(`DELETE FROM user_species WHERE user_id = $1`, [USER]);
      await markCollected(db, USER, SPECIES, null, new Date("2026-01-01T05:30:00Z"));
      expect((await first()).first).toBe("2026-01-01");
    } finally {
      process.env.TZ = tz;
    }
  });
});
