// Confirmed make and model as keywords (Make|Airbus, Model|Airbus A320neo), so files, Lightroom,
// search and other apps see them; and typed Make|/Model| tags linked back to the catalog. Files
// follow in the background: sidecars, then a refile when the Vehicles rule names a vehicle level.
import { pool } from "@lifer/core/db.js";
import { createLimiter } from "@lifer/core/lib/concurrency.js";
import { log } from "@lifer/core/lib/log.js";
import { FILING_KINDS, filingRuleFor } from "@lifer/shared";
import { getUserFileSettings } from "../lib/userFileSettings.js";
import { userModes } from "../lib/modes.js";
import { refileCapture, ruleNamesVehicle } from "../uploads/managedFolders.js";
import { syncCaptureXmpSidecarsLogged } from "../uploads/xmpSidecarSync.js";
import { USER_SOURCE } from "../captures/tagSources.js";
import { fullName, lineage, loadSubjects, matchSubjects, type Subject } from "./catalog.js";

const MAKER_LEVELS = new Set(["make", "manufacturer"]);

/** The keywords a confirmed entry gives: its make or maker, and its model unless it is a make. */
export function subjectTags(subject: Subject, byId: ReadonlyMap<string, Subject>): string[] {
  const root = lineage(subject, byId)[0];
  return [
    ...(MAKER_LEVELS.has(root.level) ? [`Make|${root.name}`] : []),
    ...(MAKER_LEVELS.has(subject.level) ? [] : [`Model|${fullName(subject, byId)}`]),
  ];
}

/** After `changed` was confirmed on, or taken off, these photos: its keywords leave and those of
 *  every entry still confirmed are set. Returns the photos whose tags changed. */
export async function writeSubjectTags(userId: string, captureIds: readonly string[], changed: string) {
  if (captureIds.length === 0) return [];
  const subjects = await loadSubjects(userId);
  const byId = new Map(subjects.map((s) => [s.id, s]));
  const res = await pool.query<{ id: string; tags: string[]; confirmed: string[] }>(
    `SELECT c.id, c.tags,
            ARRAY(SELECT subject_id FROM capture_vehicle_subjects s
                   WHERE s.capture_id = c.id AND s.state = 'confirmed' ORDER BY s.updated_at, s.subject_id) AS confirmed
       FROM captures_all c WHERE c.id = ANY($1::uuid[]) AND c.user_id = $2`,
    [captureIds, userId],
  );
  const stale = byId.has(changed) ? subjectTags(byId.get(changed)!, byId) : [];
  const updates = res.rows.flatMap((r) => {
    const wanted = r.confirmed.flatMap((id) => (byId.has(id) ? subjectTags(byId.get(id)!, byId) : []));
    const tags = [...new Set([...r.tags.filter((t) => !stale.includes(t)), ...wanted])];
    const same = tags.length === r.tags.length && tags.every((t) => r.tags.includes(t));
    const added = tags.filter((t) => !r.tags.includes(t));
    const gone = r.tags.filter((t) => !tags.includes(t));
    return same ? [] : [{ id: r.id, tags, added, gone }];
  });
  // A confirm is the user's word: the keywords it adds become theirs, as a typed tag does, and
  // taking it back drops that claim. Every subject tag is a facet tag.
  if (updates.length > 0)
    await pool.query(
      `WITH v AS (SELECT v.id, ARRAY(SELECT jsonb_array_elements_text(v.tags)) AS tags,
                         ARRAY(SELECT jsonb_array_elements_text(v.added)) AS added,
                         ARRAY(SELECT jsonb_array_elements_text(v.gone)) AS gone
                    FROM jsonb_to_recordset($1::jsonb) AS v(id uuid, tags jsonb, added jsonb, gone jsonb)),
            upd AS (UPDATE captures_all c SET tags = v.tags FROM v
                     WHERE c.id = v.id AND c.user_id = $2 RETURNING c.id, v.added, v.gone),
            took AS (DELETE FROM capture_tag_sources s USING upd
                      WHERE s.capture_id = upd.id
                        AND (s.tag = ANY(upd.added) AND s.source <> $3 OR s.tag = ANY(upd.gone) AND s.source = $3))
       INSERT INTO capture_tag_sources (capture_id, user_id, tag, source, state)
       SELECT upd.id, $2, t, $3, 'confirmed' FROM upd, unnest(upd.added) t
       ON CONFLICT (capture_id, source, tag) DO UPDATE SET state = 'confirmed', updated_at = now()`,
      [JSON.stringify(updates), userId, USER_SOURCE],
    );
  return updates.map((u) => u.id);
}

/** Sidecars for the photos whose tags changed, then a refile of every photo when a Vehicles rule
 *  names a vehicle level. Runs in the background; the promise is for callers that wait. */
export function followVehicleFiles(userId: string, retagged: readonly string[], changed: readonly string[]) {
  const limit = createLimiter(4);
  return (async () => {
    const { rules } = await getUserFileSettings(userId, "vehicles");
    const refile = FILING_KINDS.some((k) => ruleNamesVehicle(filingRuleFor(rules, k)));
    await Promise.all([
      ...retagged.map((id) => limit(() => syncCaptureXmpSidecarsLogged(userId, id))),
      ...(refile ? changed : []).map((id) =>
        limit(() =>
          refileCapture(userId, id).catch((err) =>
            log.warn({ captureId: id, err: err instanceof Error ? err.message : err }, "Couldn't re-file a vehicle"),
          ),
        ),
      ),
    ]);
  })().catch((err) => log.error({ err }, "Following a vehicle change to its files failed"));
}

/** The names in Make|/Model| tags. */
const subjectTagValues = (tags: readonly string[]) =>
  tags.flatMap((t) => (/^(Make|Model)\|./.test(t) ? [t.slice(t.indexOf("|") + 1)] : []));

/** Before relinking photos whose Make|/Model| `tag` was renamed away or deleted: drops the confirmed
 *  links it named, unless their tags still name the entry. Hand confirms share the `user` source,
 *  but they also write the tag, so renaming it is the user changing their mind. */
export async function unlinkSubjectsOfTag(userId: string, captureIds: readonly string[], tag: string): Promise<void> {
  const value = subjectTagValues([tag]);
  if (value.length === 0 || captureIds.length === 0 || !(await userModes(userId)).includes("vehicles")) return;
  const subjects = await loadSubjects(userId);
  const named = matchSubjects(subjects, value, []).map((m) => m.subjectId);
  if (named.length === 0) return;
  const res = await pool.query<{ id: string; tags: string[] }>(
    `SELECT id, tags FROM library_captures WHERE id = ANY($1::uuid[]) AND user_id = $2 AND domain = 'vehicles'`,
    [captureIds, userId],
  );
  const drops = res.rows.flatMap((r) => {
    const still = new Set(matchSubjects(subjects, subjectTagValues(r.tags), []).map((m) => m.subjectId));
    return named.filter((s) => !still.has(s)).map((s) => ({ c: r.id, s }));
  });
  if (drops.length > 0)
    await pool.query(
      // As Reset does: a link the user or an app made goes, a Lifer suggestion is suggested again.
      `WITH d AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS d(c uuid, s uuid)),
            gone AS (DELETE FROM capture_vehicle_subjects v USING d
                      WHERE v.capture_id = d.c AND v.subject_id = d.s AND v.state = 'confirmed'
                        AND v.source IN ('user', 'app'))
       UPDATE capture_vehicle_subjects v SET state = 'suggested', updated_at = now() FROM d
        WHERE v.capture_id = d.c AND v.subject_id = d.s AND v.state = 'confirmed' AND v.source NOT IN ('user', 'app')`,
      [JSON.stringify(drops)],
    );
}

/** After tags changed on these photos: a vehicle photo's Make|/Model| tags confirm the catalog
 *  entry they name (by name or synonym, nothing when none does), and its files follow. A connected
 *  app's tags (`app`) only confirm what the user hasn't already confirmed or turned down. */
export async function linkSubjectsFromTags(
  userId: string,
  captureIds: readonly string[],
  source: "user" | "app" = "user",
): Promise<void> {
  if (captureIds.length === 0 || !(await userModes(userId)).includes("vehicles")) return;
  const res = await pool.query<{ id: string; tags: string[] }>(
    `SELECT id, tags FROM library_captures WHERE id = ANY($1::uuid[]) AND user_id = $2 AND domain = 'vehicles'`,
    [captureIds, userId],
  );
  if (res.rows.length === 0) return;
  const named = res.rows.map((r) => ({ id: r.id, values: subjectTagValues(r.tags) }));
  const subjects = named.some((n) => n.values.length > 0) ? await loadSubjects(userId) : [];
  const links = named.flatMap((n) =>
    n.values.length > 0 ? matchSubjects(subjects, n.values, []).map((m) => [n.id, m.subjectId]) : [],
  );
  if (links.length > 0)
    await pool.query(
      `INSERT INTO capture_vehicle_subjects (capture_id, subject_id, state, source)
       SELECT v.c, v.s, 'confirmed', $2 FROM jsonb_to_recordset($1::jsonb) AS v(c uuid, s uuid)
       ON CONFLICT (capture_id, subject_id) DO UPDATE SET state = 'confirmed', updated_at = now()
        WHERE capture_vehicle_subjects.state ${source === "app" ? "= 'suggested'" : "<> 'confirmed'"}`,
      [JSON.stringify(links.map(([c, s]) => ({ c, s }))), source],
    );
  void followVehicleFiles(
    userId,
    [],
    res.rows.map((r) => r.id),
  );
}
