// The reference library's shape on disk, with invented names (packages/shared's fixture): events,
// trips and a by-year branch, each with the exceptions a hand-kept archive has.
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { eventFolders, monthFolders2001, tripFolders } from "@lifer/shared/src/eventsAndTripsLibrary.fixture.js";

const MORE_EVENTS = ["Spring Picnic", "Summer Barbecue", "Autumn Hayride", "Winter Party"];

/** Folder paths, "/" separated, from the picked folder. */
export function referenceTreePaths(): string[] {
  // 44 events that fit "{words} {year}" and one that doesn't.
  const events = [...eventFolders];
  for (let i = 0; events.length < 44; i++) events.push(`${MORE_EVENTS[i % 4]} ${1990 + i}`);
  events.push("Party Leftovers");
  const months2002 = ["Jan 2002", "February 2002", "Mar. 2002", "Apr 2002", "May 2002", "Sept 2002", "Dec 2002"];
  const months2003 = ["Jan 2003", "Jun 2003", "July 2003", "Aug 2003", "Nov 2003"];
  return [
    ...events.map((e) => `Family Events/${e}`),
    ...tripFolders.map((t) => `Family Trips/${t}`),
    "Family Trips/Archive/2005 Summer Vacation",
    ...["Landscapes", "People", "Other"].map((s) => `Family Trips/Chile - Patagonia 2017/${s}`),
    ...monthFolders2001.map((m) => `Miscellaneous Photos by Year/2001 Miscellaneous/${m}`),
    ...months2002.map((m) => `Miscellaneous Photos by Year/2002 Miscellaneous/${m}`),
    ...months2003.map((m) => `Miscellaneous Photos by Year/2003 Miscellaneous/${m}`),
    "Other/Photography Portfolio",
  ];
}

/** Makes the reference tree under `root`. */
export async function makeReferenceTree(root: string): Promise<void> {
  for (const p of referenceTreePaths()) await mkdir(path.join(root, ...p.split("/")), { recursive: true });
}
