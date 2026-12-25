// Runs the suite under LIFER_TEST_MODES (CI: wildlife, wildlife,general, general, general,sports):
// test accounts inserted without modes take that set from the column default. Restored when the run ends.
import pg from "pg";
import { MODES } from "@lifer/shared";

async function setDefault(url: string, modes: string[]): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(`ALTER TABLE users ALTER COLUMN modes SET DEFAULT '{${modes.join(",")}}'`);
  } finally {
    await client.end();
  }
}

export default async function setup(): Promise<(() => Promise<void>) | void> {
  const url = process.env.TEST_DATABASE_URL;
  const raw = process.env.LIFER_TEST_MODES?.trim();
  if (!url || !raw) return;
  const modes = raw.split(",").map((m) => m.trim());
  const bad = modes.find((m) => !MODES.includes(m as (typeof MODES)[number]));
  if (bad || modes.length === 0) throw new Error(`LIFER_TEST_MODES has an unknown mode: ${bad ?? raw}`);
  await setDefault(url, modes);
  return () => setDefault(url, ["wildlife"]);
}
