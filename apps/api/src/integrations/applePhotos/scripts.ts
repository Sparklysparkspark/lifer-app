// AppleScript for setting keywords on photos already in Apple Photos (macOS). PhotoKit can't write
// keywords; Photos' scripting dictionary can (media item's `keywords`). Every value goes in as an
// osascript argument, never into the script text, so a name can't change what the script does.
import { execFile } from "node:child_process";

/** Finds media items by original file name. Prints "name<TAB>id<TAB>days,seconds" per hit (local
 *  time since 1970, split since AppleScript integers stop at 2^29), then "tz<TAB>offset". */
export const LOOKUP_SCRIPT = `on run argv
	set e to current date
	set day of e to 1
	set year of e to 1970
	set month of e to January
	set time of e to 0
	set out to {}
	tell application "Photos"
		repeat with n in argv
			set fname to n as text
			repeat with m in (every media item whose filename is fname)
				set stamp to ""
				set d to date of m
				if d is not missing value then
					set s to d - e
					set stamp to ((s div 86400) as text) & "," & ((s mod 86400) as integer as text)
				end if
				set end of out to fname & tab & (id of m) & tab & stamp
			end repeat
		end repeat
	end tell
	set end of out to "tz" & tab & ((time to GMT) as text)
	set AppleScript's text item delimiters to linefeed
	return out as text
end run`;

/** Sets one media item's keywords (argv: id, how many to remove, those, then the ones it should
 *  have): removes the given ones it no longer should have, adds the missing ones, and keeps every
 *  other keyword. Prints how many it removed, then each keyword it added, one per line. */
export const SET_KEYWORDS_SCRIPT = `on run argv
	set itemId to item 1 of argv
	set removeCount to (item 2 of argv) as integer
	set toRemove to {}
	if removeCount > 0 then set toRemove to items 3 thru (2 + removeCount) of argv
	set wanted to {}
	if (count of argv) > (2 + removeCount) then set wanted to items (3 + removeCount) thru -1 of argv
	tell application "Photos"
		set m to media item id itemId
		set kw to keywords of m
		if kw is missing value then set kw to {}
		set kept to {}
		set removed to 0
		repeat with k in kw
			set k to k as text
			if toRemove contains {k} and wanted does not contain {k} then
				set removed to removed + 1
			else
				set end of kept to k
			end if
		end repeat
		set added to {}
		repeat with k in wanted
			set k to k as text
			if kept does not contain {k} then
				set end of kept to k
				set end of added to k
			end if
		end repeat
		if removed > 0 or (count of added) > 0 then set keywords of m to kept
	end tell
	set AppleScript's text item delimiters to linefeed
	return ((removed as text) & linefeed & (added as text))
end run`;

/** Asks Photos its version: a cheap check that it opens and that the app may control it. */
export const REACH_SCRIPT = `tell application "Photos" to return version as text`;

/** Imports the files in argv (POSIX paths) without Photos' duplicate dialog, printing each new
 *  media item's id, one per line. */
export const IMPORT_SCRIPT = `on run argv
	set toImport to {}
	repeat with p in argv
		set end of toImport to (POSIX file (p as text)) as alias
	end repeat
	set out to {}
	tell application "Photos"
		set imported to import toImport skip check duplicates true
		if imported is not missing value then
			repeat with m in imported
				set end of out to (id of m)
			end repeat
		end if
	end tell
	set AppleScript's text item delimiters to linefeed
	return out as text
end run`;

/** Adds media items (argv: album name, then ids) to the album of that name, made if it's missing. */
export const ADD_TO_ALBUM_SCRIPT = `on run argv
	set albumName to item 1 of argv
	tell application "Photos"
		if exists album albumName then
			set a to album albumName
		else
			set a to make new album named albumName
		end if
		set ms to {}
		repeat with i from 2 to count of argv
			set end of ms to media item id (item i of argv)
		end repeat
		add ms to a
	end tell
	return ""
end run`;

/** Reads SET_KEYWORDS_SCRIPT's output. */
export function parseSetKeywords(output: string): { removed: number; added: string[] } {
  const [first = "0", ...rest] = output.split(/\r?\n/);
  return { removed: Number(first) || 0, added: rest.filter(Boolean) };
}

export interface PhotosCandidate {
  name: string;
  id: string;
  /** UTC milliseconds, or null when Photos has no date for it. */
  takenAt: number | null;
}

/** Reads LOOKUP_SCRIPT's output. */
export function parseLookup(output: string): PhotosCandidate[] {
  const lines = output.split(/\r?\n/).filter(Boolean);
  const tz = Number(lines.find((l) => l.startsWith("tz\t"))?.split("\t")[1] ?? 0) || 0;
  return lines
    .filter((l) => !l.startsWith("tz\t"))
    .map((l) => l.split("\t"))
    .filter((parts) => parts.length >= 2 && parts[1])
    .map(([name, id, stamp]) => {
      const [days, secs] = (stamp ?? "").split(",").map(Number);
      const local = stamp && Number.isFinite(days) && Number.isFinite(secs) ? days * 86400 + secs : null;
      return { name, id, takenAt: local == null ? null : (local - tz) * 1000 };
    });
}

// Photos shows the camera's clock read in the Mac's time zone, and the zone offset used is today's,
// so a match allows for any zone and a daylight saving hour.
const MATCH_WINDOW_MS = 15 * 60 * 60 * 1000;

/** The Photos item that is this photo: a file name hit taken at the same time (closest wins). With
 *  no time in Lifer, only a single hit counts, since camera file names repeat. */
export function pickMatch(candidates: PhotosCandidate[], takenAt: Date | null): string | null {
  const unique = [...new Map(candidates.map((c) => [c.id, c])).values()];
  if (unique.length === 0) return null;
  if (!takenAt) return unique.length === 1 ? unique[0].id : null;
  const dated = unique
    .filter((c) => c.takenAt != null && Math.abs(c.takenAt - takenAt.getTime()) <= MATCH_WINDOW_MS)
    .sort((a, b) => Math.abs(a.takenAt! - takenAt.getTime()) - Math.abs(b.takenAt! - takenAt.getTime()));
  if (dated.length > 0) return dated[0].id;
  return unique.length === 1 && unique[0].takenAt == null ? unique[0].id : null;
}

export type PhotosProblem = "automation_denied" | "photos_unavailable";

export class ApplePhotosError extends Error {
  constructor(
    readonly problem: PhotosProblem | null,
    message: string,
  ) {
    super(message);
  }
}

/** The AppleScript error number in osascript's message ("... (-1743)"), or null. */
export function scriptErrorNumber(message: string): number | null {
  const m = /\((-?\d+)\)\s*$/.exec(message.trim());
  return m ? Number(m[1]) : null;
}

const toError = (stderr: string): ApplePhotosError => {
  const n = scriptErrorNumber(stderr);
  // -1743: the user said no (or never answered) to Lifer controlling Photos.
  if (n === -1743) return new ApplePhotosError("automation_denied", "Lifer isn't allowed to control Photos");
  // -600: Photos isn't running and couldn't be started; -10660: it's busy or not open yet.
  if (n === -600 || n === -10660) return new ApplePhotosError("photos_unavailable", "Photos couldn't be opened");
  return new ApplePhotosError(null, stderr.trim() || "Photos didn't answer");
};

/** Runs a script with osascript and returns what it printed. */
export function runOsascript(script: string, args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "/usr/bin/osascript",
      // "--" so a file name starting with "-" isn't read as an osascript option.
      ["-e", script, "--", ...args],
      { timeout: 5 * 60_000, maxBuffer: 16 * 1024 * 1024, signal },
      (err, stdout, stderr) => {
        if (err) reject(toError(String(stderr || err.message)));
        else resolve(String(stdout).trim());
      },
    );
  });
}
