// A small iCalendar (RFC 5545) reader for league schedules: each VEVENT's SUMMARY, LOCATION,
// DTSTART and DTEND (or DURATION), with folded lines, escapes, IANA and VTIMEZONE time zones,
// floating times, all-day dates, RRULE, EXDATE, RECURRENCE-ID and cancelled events. The file is
// untrusted: sizes are capped, loops are bounded, and nothing in it (URLs included) is ever fetched.
import { NAME_MAX_LENGTH } from "@lifer/shared";

export const MAX_ICS_BYTES = 2_000_000;
export const MAX_ICS_EVENTS = 2000;
// An open-ended repeat stops a year after it starts: about one season.
const OPEN_RULE_DAYS = 366;
// Any rule stops after this many periods or five years, so a crafted rule can't spin.
const MAX_PERIODS = 5000;
const MAX_RULE_DAYS = 5 * 366;
const VENUE_MAX = 500;
const DAY = 86_400_000;

export interface IcsEvent {
  /** SUMMARY, or null when it has none. */
  name: string | null;
  venue: string | null;
  /** The day it starts, as the calendar shows it. */
  date: string;
  /** The last day, for an all-day event over several days; else `date`. */
  endDate: string;
  /** Null for an all-day event. */
  startsAt: string | null;
  endsAt: string | null;
}

export interface IcsFile {
  events: IcsEvent[];
  /** More than MAX_ICS_EVENTS; the first ones by start are kept. */
  truncated: boolean;
  /** Cancelled events and ones with no readable start. */
  skipped: number;
  problem: "too_large" | "not_calendar" | null;
}

interface Prop {
  params: Record<string, string>;
  value: string;
}
type Props = Map<string, Prop[]>;
interface Component {
  name: string;
  props: Props;
  children: Component[];
}

/** Wall-clock time as if it were UTC, in ms; arithmetic on it never meets a DST jump. */
type Wall = number;
type Zone = (wall: Wall) => number;

interface Stamp {
  wall: Wall;
  allDay: boolean;
  /** Ends in Z: already UTC. */
  utc: boolean;
  tzid: string | undefined;
}

// ---- Lines ----

function unfold(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r\n|\n|\r/)) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && out.length > 0) out[out.length - 1] += line.slice(1);
    else if (line) out.push(line);
  }
  return out;
}

/** NAME;P=V;P="V:W":VALUE, with quoted parameter values that may hold ':' or ';'. */
function contentLine(line: string): { name: string; params: Record<string, string>; value: string } | null {
  const params: Record<string, string> = {};
  let i = 0;
  while (i < line.length && line[i] !== ";" && line[i] !== ":") i++;
  const name = line.slice(0, i).toUpperCase();
  while (line[i] === ";") {
    const eq = line.indexOf("=", i);
    if (eq < 0) return null;
    const key = line.slice(i + 1, eq).toUpperCase();
    let j = eq + 1;
    let val = "";
    while (j < line.length && line[j] !== ";" && line[j] !== ":") {
      if (line[j] === '"') {
        const close = line.indexOf('"', j + 1);
        if (close < 0) return null;
        val += line.slice(j + 1, close);
        j = close + 1;
      } else val += line[j++];
    }
    params[key] = val;
    i = j;
  }
  if (line[i] !== ":" || !name) return null;
  return { name, params, value: line.slice(i + 1) };
}

function components(lines: string[]): Component[] {
  const root: Component = { name: "", props: new Map(), children: [] };
  const stack = [root];
  for (const raw of lines) {
    const cl = contentLine(raw);
    if (!cl) continue;
    const top = stack[stack.length - 1];
    if (cl.name === "BEGIN") {
      const c: Component = { name: cl.value.trim().toUpperCase(), props: new Map(), children: [] };
      top.children.push(c);
      stack.push(c);
    } else if (cl.name === "END") {
      // A stray END closes up to its BEGIN, or is ignored.
      const name = cl.value.trim().toUpperCase();
      let at = stack.length - 1;
      while (at > 0 && stack[at].name !== name) at--;
      if (at > 0) stack.length = at;
    } else {
      const list = top.props.get(cl.name) ?? [];
      list.push({ params: cl.params, value: cl.value });
      top.props.set(cl.name, list);
    }
  }
  return root.children;
}

const first = (props: Props, name: string) => props.get(name)?.[0];

function unescapeText(v: string): string {
  return v.replace(/\\([\\;,nN])/g, (_, c: string) => (c === "n" || c === "N" ? "\n" : c));
}

// ---- Dates and zones ----

function parseStamp(value: string, params: Record<string, string>): Stamp | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/i.exec(value.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6]].map((x) => Number(x ?? 0));
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return null;
  const allDay = m[4] === undefined || params.VALUE?.toUpperCase() === "DATE";
  return {
    wall: Date.UTC(y, mo - 1, d, allDay ? 0 : h, allDay ? 0 : mi, allDay ? 0 : s),
    allDay,
    utc: !!m[7],
    tzid: params.TZID,
  };
}

const dayOf = (wall: Wall) => new Date(wall).toISOString().slice(0, 10);
// Positive for walls before 1970 too (VTIMEZONE rules often start in 1601).
const timeOfDay = (wall: Wall) => ((wall % DAY) + DAY) % DAY;

const formats = new Map<string, Intl.DateTimeFormat | null>();
function formatFor(zone: string): Intl.DateTimeFormat | null {
  if (!formats.has(zone)) {
    try {
      formats.set(
        zone,
        new Intl.DateTimeFormat("en-US", {
          timeZone: zone,
          hourCycle: "h23",
          year: "numeric",
          month: "numeric",
          day: "numeric",
          hour: "numeric",
          minute: "numeric",
          second: "numeric",
        }),
      );
    } catch {
      formats.set(zone, null);
    }
  }
  return formats.get(zone)!;
}

export const isTimeZone = (zone: string) => formatFor(zone) !== null;

function ianaZone(zone: string): Zone | null {
  const fmt = formatFor(zone);
  if (!fmt) return null;
  const offsetAt = (utc: number) => {
    const p = Object.fromEntries(fmt.formatToParts(utc).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(utc / 1000) * 1000;
  };
  // Two passes settle on the offset in force at that wall time, DST included.
  return (wall) => wall - offsetAt(wall - offsetAt(wall));
}

const OFFSET = /^([+-])(\d{2})(\d{2})(\d{2})?$/;
function parseOffset(v: string | undefined): number | null {
  const m = v && OFFSET.exec(v.trim());
  if (!m) return null;
  return (m[1] === "-" ? -1 : 1) * ((Number(m[2]) * 60 + Number(m[3])) * 60 + Number(m[4] ?? 0)) * 1000;
}

interface Observance {
  start: Wall;
  to: number;
  from: number;
  rule: Rule | null;
  rdates: Wall[];
}

/** A VTIMEZONE as a zone: the observance whose latest onset is at or before the wall time wins. */
function vtimezone(c: Component): Zone | null {
  const obs: Observance[] = [];
  for (const o of c.children) {
    if (o.name !== "STANDARD" && o.name !== "DAYLIGHT") continue;
    const start = first(o.props, "DTSTART");
    const stamp = start && parseStamp(start.value, {});
    const to = parseOffset(first(o.props, "TZOFFSETTO")?.value);
    const from = parseOffset(first(o.props, "TZOFFSETFROM")?.value) ?? to;
    if (!stamp || to === null || from === null) continue;
    const rr = first(o.props, "RRULE");
    obs.push({
      start: stamp.wall,
      to,
      from,
      rule: rr ? parseRule(rr.value) : null,
      rdates: (o.props.get("RDATE") ?? []).flatMap((p) =>
        p.value.split(",").flatMap((v) => parseStamp(v, {})?.wall ?? []),
      ),
    });
  }
  if (obs.length === 0) return null;
  const onsetBefore = (o: Observance, wall: Wall): number | null => {
    if (o.start > wall) return null;
    let best = o.start;
    for (const r of o.rdates) if (r <= wall && r > best) best = r;
    if (o.rule) {
      const year = new Date(wall).getUTCFullYear();
      for (const y of [year - 1, year]) {
        for (const t of yearlyOnsets(o, y)) if (t >= o.start && t <= wall && t > best) best = t;
      }
    }
    return best;
  };
  const earliest = obs.reduce((a, b) => (b.start < a.start ? b : a));
  return (wall) => {
    let pick: Observance | null = null;
    let at = -Infinity;
    for (const o of obs) {
      const t = onsetBefore(o, wall);
      if (t !== null && t > at) [pick, at] = [o, t];
    }
    return wall - (pick ? pick.to : earliest.from);
  };
}

/** A time zone rule's onsets in one year (yearly rules only, which is all a VTIMEZONE uses). */
function yearlyOnsets(o: Observance, year: number): Wall[] {
  const r = o.rule!;
  if (r.until !== null && Date.UTC(year, 0, 1) > r.until.wall + DAY) return [];
  const tod = timeOfDay(o.start);
  const months = r.byMonth.length ? r.byMonth : [new Date(o.start).getUTCMonth() + 1];
  return months.flatMap((m) => monthDays(year, m, r, new Date(o.start).getUTCDate()).map((d) => d + tod));
}

// ---- Recurrence ----

const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

interface Rule {
  freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  interval: number;
  count: number | null;
  until: Stamp | null;
  byDay: Array<{ n: number; wd: number }>;
  byMonthDay: number[];
  byMonth: number[];
}

function parseRule(value: string): Rule | null {
  const parts = Object.fromEntries(
    value.split(";").map((p) => {
      const [k, v = ""] = p.split("=");
      return [k.toUpperCase(), v.toUpperCase()];
    }),
  );
  const freq = parts.FREQ;
  if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY" && freq !== "YEARLY") return null;
  const ints = (v: string | undefined, lo: number, hi: number) =>
    (v ?? "")
      .split(",")
      .filter(Boolean)
      .map(Number)
      .filter((n) => Number.isInteger(n) && n !== 0 && Math.abs(n) >= lo && Math.abs(n) <= hi);
  return {
    freq,
    interval: Math.min(Math.max(Number(parts.INTERVAL) || 1, 1), 1000),
    count: parts.COUNT ? Math.max(Number(parts.COUNT) || 0, 0) : null,
    until: parts.UNTIL ? parseStamp(parts.UNTIL, {}) : null,
    byDay: (parts.BYDAY ?? "").split(",").flatMap((d) => {
      const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(d);
      return m ? [{ n: Number(m[1] ?? 0), wd: WEEKDAYS.indexOf(m[2]) }] : [];
    }),
    byMonthDay: ints(parts.BYMONTHDAY, 1, 31),
    byMonth: ints(parts.BYMONTH, 1, 12),
  };
}

/** The days (midnight walls) of month `m` (1-12) a monthly or yearly rule picks. */
function monthDays(year: number, m: number, r: Rule, startDay: number): Wall[] {
  const len = new Date(Date.UTC(year, m, 0)).getUTCDate();
  const at = (d: number) => Date.UTC(year, m - 1, d);
  let days: number[];
  if (r.byDay.length) {
    days = [];
    for (const { n, wd } of r.byDay) {
      const all: number[] = [];
      for (let d = 1; d <= len; d++) if (new Date(at(d)).getUTCDay() === wd) all.push(d);
      if (n === 0) days.push(...all);
      else {
        const pick = n > 0 ? all[n - 1] : all[all.length + n];
        if (pick) days.push(pick);
      }
    }
    if (r.byMonthDay.length) days = days.filter((d) => r.byMonthDay.some((x) => (x > 0 ? x : len + x + 1) === d));
  } else if (r.byMonthDay.length) days = r.byMonthDay.map((x) => (x > 0 ? x : len + x + 1));
  else days = [startDay];
  return [...new Set(days)]
    .filter((d) => d >= 1 && d <= len)
    .sort((a, b) => a - b)
    .map(at);
}

/** Every start of a repeating event, as walls, DTSTART first. `toUtc` checks an UNTIL in UTC. */
function expand(start: Wall, r: Rule, toUtc: (w: Wall) => number, limit: number): Wall[] {
  const out: Wall[] = [];
  const tod = timeOfDay(start);
  const day0 = start - tod;
  const s = new Date(start);
  const horizon = start + (r.count === null && r.until === null ? OPEN_RULE_DAYS : MAX_RULE_DAYS) * DAY;
  const max = Math.min(r.count ?? Infinity, limit);
  const past = (w: Wall) =>
    w > horizon ||
    (r.until !== null && (r.until.utc ? toUtc(w) > r.until.wall : w > r.until.wall + (r.until.allDay ? DAY - 1 : 0)));
  const keepDay = (d: Wall) => {
    const x = new Date(d);
    if (r.byMonth.length && !r.byMonth.includes(x.getUTCMonth() + 1)) return false;
    if (r.freq === "DAILY" && r.byDay.length && !r.byDay.some((b) => b.wd === x.getUTCDay())) return false;
    return true;
  };
  for (let k = 0; k < MAX_PERIODS && out.length < max; k++) {
    let days: Wall[];
    const step = k * r.interval;
    if (r.freq === "DAILY") days = [day0 + step * DAY];
    else if (r.freq === "WEEKLY") {
      // Weeks start on Monday (the RFC's default WKST).
      const monday = day0 - ((s.getUTCDay() + 6) % 7) * DAY + step * 7 * DAY;
      const wds = r.byDay.length ? r.byDay.map((b) => b.wd) : [s.getUTCDay()];
      days = [...new Set(wds)].map((wd) => monday + ((wd + 6) % 7) * DAY).sort((a, b) => a - b);
    } else if (r.freq === "MONTHLY") {
      const mi = s.getUTCMonth() + step;
      days = monthDays(s.getUTCFullYear() + Math.floor(mi / 12), (mi % 12) + 1, r, s.getUTCDate());
    } else {
      const y = s.getUTCFullYear() + step;
      const months = r.byMonth.length ? r.byMonth : [s.getUTCMonth() + 1];
      days = [...months].sort((a, b) => a - b).flatMap((m) => monthDays(y, m, r, s.getUTCDate()));
    }
    if (days.length && days[0] + tod > horizon) break;
    for (const d of days) {
      const w = d + tod;
      if (w < start || !keepDay(d)) continue;
      if (past(w)) return out;
      out.push(w);
      if (out.length >= max) break;
    }
  }
  return out;
}

const DURATION = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i;
function parseDuration(v: string | undefined): number | null {
  const m = v && DURATION.exec(v.trim());
  if (!m) return null;
  const [w, d, h, mi, s] = [m[2], m[3], m[4], m[5], m[6]].map((x) => Number(x ?? 0));
  return (m[1] === "-" ? -1 : 1) * ((((w * 7 + d) * 24 + h) * 60 + mi) * 60 + s) * 1000;
}

// ---- The file ----

/** Reads a calendar file; floating times and all-day dates are read in `localZone` (IANA). */
export function parseIcs(text: string, localZone: string): IcsFile {
  const none = (problem: IcsFile["problem"]): IcsFile => ({ events: [], truncated: false, skipped: 0, problem });
  if (Buffer.byteLength(text, "utf8") > MAX_ICS_BYTES) return none("too_large");
  const cals = components(unfold(text.replace(/^\uFEFF/, ""))).filter((c) => c.name === "VCALENDAR");
  if (cals.length === 0) return none("not_calendar");

  const local = ianaZone(localZone) ?? ianaZone("UTC")!;
  const defined = new Map<string, Zone>();
  for (const c of cals.flatMap((x) => x.children)) {
    const id = c.name === "VTIMEZONE" ? first(c.props, "TZID")?.value : undefined;
    const zone = id ? vtimezone(c) : null;
    if (id && zone) defined.set(id, zone);
  }
  const zones = new Map<string, Zone>();
  const zoneFor = (tzid: string | undefined): Zone => {
    if (!tzid) return local;
    if (!zones.has(tzid)) {
      // A real IANA name beats the file's own rules; then the file's VTIMEZONE; then an IANA name
      // inside a vendor prefix ("/mozilla.org/.../America/New_York"); else the floating zone.
      const tail = /((?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc)\/[\w+\-/]+)$/.exec(
        tzid,
      )?.[1];
      zones.set(tzid, ianaZone(tzid) ?? defined.get(tzid) ?? (tail ? ianaZone(tail) : null) ?? local);
    }
    return zones.get(tzid)!;
  };
  const utcOf = (st: Stamp) => (st.utc ? st.wall : zoneFor(st.tzid)(st.wall));
  // A wall time in the event's own zone, for the date the calendar shows.
  const wallIn = (st: Stamp, utc: number) =>
    st.utc ? utc + (utc - local(utc)) : utc - (zoneFor(st.tzid)(st.wall) - st.wall);

  const vevents = cals.flatMap((c) => c.children).filter((c) => c.name === "VEVENT");
  // Instances a RECURRENCE-ID event replaces, by UID and start in UTC.
  const replaced = new Set<string>();
  for (const e of vevents) {
    const rid = first(e.props, "RECURRENCE-ID");
    const st = rid && parseStamp(rid.value, rid.params);
    if (st) replaced.add(`${first(e.props, "UID")?.value ?? ""}|${st.allDay ? st.wall : utcOf(st)}`);
  }

  const events: IcsEvent[] = [];
  let skipped = 0;
  let truncated = false;
  // Kept bounded while reading: the earliest MAX_ICS_EVENTS are trimmed to at the end.
  const room = MAX_ICS_EVENTS * 4;
  for (const e of vevents) {
    if (events.length >= room) {
      truncated = true;
      break;
    }
    const ds = first(e.props, "DTSTART");
    const start = ds && parseStamp(ds.value, ds.params);
    if (!start || first(e.props, "STATUS")?.value.trim().toUpperCase() === "CANCELLED") {
      skipped++;
      continue;
    }
    const summary = first(e.props, "SUMMARY");
    const name = summary
      ? unescapeText(summary.value).replace(/\s+/g, " ").trim().slice(0, NAME_MAX_LENGTH) || null
      : null;
    const location = first(e.props, "LOCATION");
    const venue = location
      ? unescapeText(location.value)
          .replace(/\s*\n\s*/g, ", ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, VENUE_MAX) || null
      : null;
    const de = first(e.props, "DTEND");
    const endStamp = de ? parseStamp(de.value, de.params) : null;
    const duration = parseDuration(first(e.props, "DURATION")?.value);
    const uid = first(e.props, "UID")?.value ?? "";
    const isOverride = e.props.has("RECURRENCE-ID");

    let starts: Wall[] = [start.wall];
    const rr = first(e.props, "RRULE");
    const rule = rr && !isOverride ? parseRule(rr.value) : null;
    if (rule) starts = expand(start.wall, rule, (w) => utcOf({ ...start, wall: w }), room - events.length);
    const exdates = new Set(
      (e.props.get("EXDATE") ?? []).flatMap((p) =>
        p.value.split(",").flatMap((v) => {
          const x = parseStamp(v, p.params);
          return x ? [x.allDay || start.allDay ? x.wall - timeOfDay(x.wall) : utcOf(x)] : [];
        }),
      ),
    );

    if (start.allDay) {
      const days = endStamp?.allDay
        ? Math.max(1, Math.round((endStamp.wall - start.wall) / DAY))
        : duration && duration > 0
          ? Math.max(1, Math.ceil(duration / DAY))
          : 1;
      for (const w of starts) {
        if (exdates.has(w) || (!isOverride && replaced.has(`${uid}|${w}`))) continue;
        events.push({
          name,
          venue,
          date: dayOf(w),
          endDate: dayOf(w + (days - 1) * DAY),
          startsAt: null,
          endsAt: null,
        });
      }
      continue;
    }
    const startUtc = utcOf(start);
    const length = endStamp && !endStamp.allDay ? utcOf(endStamp) - startUtc : duration;
    for (const w of starts) {
      const utc = w === start.wall ? startUtc : utcOf({ ...start, wall: w });
      if (exdates.has(utc) || (!isOverride && replaced.has(`${uid}|${utc}`))) continue;
      const day = dayOf(start.utc ? wallIn(start, utc) : w);
      events.push({
        name,
        venue,
        date: day,
        endDate: day,
        startsAt: new Date(utc).toISOString(),
        endsAt: length && length > 0 ? new Date(utc + length).toISOString() : null,
      });
    }
  }
  events.sort((a, b) => (a.startsAt ?? a.date).localeCompare(b.startsAt ?? b.date));
  if (events.length > MAX_ICS_EVENTS) {
    truncated = true;
    events.length = MAX_ICS_EVENTS;
  }
  return { events, truncated, skipped, problem: null };
}
