// Sports: the sports offered when adding a team or event, and the shapes the Sports API answers.
// `id` is stored; `name` is English, as other UI words come from en.json.
export const SPORTS = [
  { id: "soccer", name: "Soccer" },
  { id: "basketball", name: "Basketball" },
  { id: "baseball", name: "Baseball" },
  { id: "softball", name: "Softball" },
  { id: "american-football", name: "American football" },
  { id: "ice-hockey", name: "Ice hockey" },
  { id: "field-hockey", name: "Field hockey" },
  { id: "volleyball", name: "Volleyball" },
  { id: "rugby", name: "Rugby" },
  { id: "cricket", name: "Cricket" },
  { id: "lacrosse", name: "Lacrosse" },
  { id: "netball", name: "Netball" },
  { id: "handball", name: "Handball" },
  { id: "water-polo", name: "Water polo" },
  { id: "tennis", name: "Tennis" },
  { id: "athletics", name: "Track and field" },
  { id: "cross-country", name: "Cross country" },
  { id: "swimming", name: "Swimming" },
  { id: "gymnastics", name: "Gymnastics" },
  { id: "wrestling", name: "Wrestling" },
  { id: "cycling", name: "Cycling" },
  { id: "golf", name: "Golf" },
  { id: "other", name: "Other" },
] as const;
export type SportId = (typeof SPORTS)[number]["id"];

export interface Season {
  id: string;
  sport: string;
  name: string;
  startsOn: string | null;
  endsOn: string | null;
}

export interface SportsEvent {
  tripId: string;
  sport: string;
  seasonId: string | null;
  startsAt: string | null;
  endsAt: string | null;
  venue: string | null;
  lat: number | null;
  lon: number | null;
  score: string | null;
}

export interface Team {
  id: string;
  sport: string;
  name: string;
  shortName: string | null;
}

export interface Player {
  id: string;
  name: string;
}

export interface RosterEntry {
  id: string;
  teamId: string;
  playerId: string;
  seasonId: string | null;
  number: string | null;
  position: string | null;
}

export interface EventTeam {
  tripId: string;
  teamId: string;
  side: "home" | "away" | null;
}

/** An event's name before the user types one: `<date> <home> v <away>`, else `<date> <venue>`,
 *  else the date. `date` is YYYY-MM-DD. */
export function defaultEventName(e: {
  date: string;
  home?: string | null;
  away?: string | null;
  venue?: string | null;
}): string {
  const home = e.home?.trim();
  const away = e.away?.trim();
  const venue = e.venue?.trim();
  if (home && away) return `${e.date} ${home} v ${away}`;
  if (venue) return `${e.date} ${venue}`;
  return e.date;
}
