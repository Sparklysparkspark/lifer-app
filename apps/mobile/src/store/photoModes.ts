import { MODES } from "@lifer/shared";
import type { Db } from "./db";

/** The modes the paired desktop has switched on; the phone shows only their photos. */
export async function getPhotoModes(db: Db): Promise<string[]> {
  return (await db.all<{ mode: string }>("SELECT mode FROM modes_on ORDER BY mode")).map((r) => r.mode);
}

/** Replaces the modes switched on; unknown ones are left out, and a list with none known keeps what's there. */
export async function setPhotoModes(db: Db, modes: readonly string[]): Promise<void> {
  const known = MODES.filter((m) => modes.includes(m));
  if (!known.length) return;
  await db.tx(async () => {
    await db.run("DELETE FROM modes_on");
    for (const m of known) await db.run("INSERT INTO modes_on (mode) VALUES (?)", [m]);
  });
}
