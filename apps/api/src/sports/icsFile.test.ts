import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_ICS_BYTES, MAX_ICS_EVENTS, parseIcs } from "./icsFile.js";

const fixture = (name: string) => readFileSync(path.join(import.meta.dirname, "__fixtures__", name), "utf8");
const cal = (...lines: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...lines, "END:VCALENDAR"].join("\r\n");
const vevent = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"];

describe("parseIcs", () => {
  it("reads a Google export: folded and escaped text, an IANA zone, a weekly repeat over a DST change with an EXDATE and a moved instance, and a cancelled game", () => {
    const { events, skipped, problem } = parseIcs(fixture("schedule-google.ics"), "UTC");
    expect(problem).toBeNull();
    expect(skipped).toBe(1);
    expect(events).toEqual([
      {
        name: "Lions practice",
        venue: "Field 1",
        date: "2026-03-03",
        endDate: "2026-03-03",
        startsAt: "2026-03-04T01:00:00.000Z",
        endsAt: "2026-03-04T02:30:00.000Z",
      },
      {
        name: "Riverside Lions v Harbor Hawks",
        venue: "Field 3, Riverside Park, 100 Main St, Riverside, CA 90000, United States",
        date: "2026-03-07",
        endDate: "2026-03-07",
        startsAt: "2026-03-07T18:00:00.000Z",
        endsAt: "2026-03-07T20:00:00.000Z",
      },
      // After the clocks change: still 5 pm in Los Angeles.
      expect.objectContaining({ name: "Lions practice", date: "2026-03-10", startsAt: "2026-03-11T00:00:00.000Z" }),
      // 17 March is excluded; 24 March moved to 6 pm.
      expect.objectContaining({
        name: "Lions practice (late)",
        date: "2026-03-24",
        startsAt: "2026-03-25T01:00:00.000Z",
      }),
    ]);
  });

  it("reads an Apple export: UTC times, an all-day tournament over two days, a floating time and an event with no title", () => {
    const { events } = parseIcs(fixture("schedule-apple.ics"), "America/New_York");
    expect(events).toEqual([
      expect.objectContaining({
        name: "Harbor Hawks at Riverside Lions",
        venue: "Riverside Gym, Riverside",
        // 7 pm in New York, though the next day in UTC.
        date: "2026-04-10",
        startsAt: "2026-04-10T23:00:00.000Z",
        endsAt: "2026-04-11T01:00:00.000Z",
      }),
      expect.objectContaining({ name: "Lions v Owls", startsAt: "2026-04-15T22:00:00.000Z" }),
      {
        name: null,
        venue: "Harbor Gym",
        date: "2026-04-20",
        endDate: "2026-04-20",
        startsAt: "2026-04-20T22:00:00.000Z",
        endsAt: null,
      },
      {
        name: "Spring Tournament",
        venue: null,
        date: "2026-05-02",
        endDate: "2026-05-03",
        startsAt: null,
        endsAt: null,
      },
    ]);
  });

  it("reads an Outlook export: CRLF, a Windows zone name defined by its VTIMEZONE across the autumn change, DURATION and a monthly repeat", () => {
    const { events } = parseIcs(fixture("schedule-outlook.ics"), "UTC");
    expect(events.map((e) => [e.name, e.date, e.startsAt, e.endsAt])).toEqual([
      ["Eastside Otters v North Bears", "2026-10-31", "2026-10-31T17:00:00.000Z", "2026-10-31T19:00:00.000Z"],
      ["Eastside Otters v Lake Pike", "2026-11-07", "2026-11-07T18:00:00.000Z", "2026-11-07T20:00:00.000Z"],
      ["Skills clinic", "2026-12-05", "2026-12-05T14:00:00.000Z", "2026-12-05T15:00:00.000Z"],
      ["Skills clinic", "2027-01-02", "2027-01-02T14:00:00.000Z", "2027-01-02T15:00:00.000Z"],
    ]);
  });

  it("finds an IANA zone inside a vendor prefix and reads quoted parameters", () => {
    const { events } = parseIcs(
      cal(
        ...vevent(
          'DTSTART;TZID="/mozilla.org/20050126_1/Europe/London":20260701T150000',
          'SUMMARY;ALTREP="https://x.example/a:b":Final',
        ),
      ),
      "UTC",
    );
    expect(events[0]).toMatchObject({ name: "Final", startsAt: "2026-07-01T14:00:00.000Z" });
  });

  it("stops an open-ended repeat after about a season, honours UNTIL and caps a file at the event limit", () => {
    const open = parseIcs(cal(...vevent("DTSTART:20260105T180000Z", "RRULE:FREQ=WEEKLY", "SUMMARY:Training")), "UTC");
    expect(open.events).toHaveLength(53);
    const until = parseIcs(
      cal(...vevent("DTSTART:20260105T180000Z", "RRULE:FREQ=DAILY;INTERVAL=2;UNTIL=20260111T180000Z", "SUMMARY:Camp")),
      "UTC",
    );
    expect(until.events.map((e) => e.date)).toEqual(["2026-01-05", "2026-01-07", "2026-01-09", "2026-01-11"]);
    const huge = parseIcs(
      cal(...vevent("DTSTART:20260101T080000Z", "RRULE:FREQ=DAILY;COUNT=100000", "SUMMARY:x")),
      "UTC",
    );
    expect(huge.events.length).toBeLessThanOrEqual(MAX_ICS_EVENTS);
    const many = parseIcs(
      cal(
        ...Array.from({ length: 2500 }, (_, i) =>
          vevent(
            `DTSTART:2026${String((Math.floor(i / 28) % 12) + 1).padStart(2, "0")}${String((i % 28) + 1).padStart(2, "0")}T0${i % 10}0000Z`,
            `SUMMARY:Game ${i}`,
          ),
        ).flat(),
      ),
      "UTC",
    );
    expect(many).toMatchObject({ truncated: true });
    expect(many.events).toHaveLength(MAX_ICS_EVENTS);
  });

  it("refuses a file that's too large or isn't a calendar, and skips broken lines and dates", () => {
    expect(parseIcs("x".repeat(MAX_ICS_BYTES + 1), "UTC").problem).toBe("too_large");
    expect(parseIcs("Name,Date\nLions,2026-01-01", "UTC").problem).toBe("not_calendar");
    expect(parseIcs("\uFEFF" + cal(...vevent("DTSTART:20260601", "SUMMARY:A")), "UTC").events).toHaveLength(1);
    const odd = parseIcs(
      cal(
        ...vevent("DTSTART:20261345T250000", "SUMMARY:Bad"),
        "garbage line without colon",
        ...vevent("DTSTART:20260601", "SUMMARY:Good"),
      ),
      "Not/AZone",
    );
    expect(odd).toMatchObject({ skipped: 1, problem: null });
    expect(odd.events).toEqual([expect.objectContaining({ name: "Good", date: "2026-06-01", startsAt: null })]);
  });
});
