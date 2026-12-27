import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

import { formatTimeTick } from "../../src/lib/format";
import {
  closedUntil,
  normalizeClosedHours,
  toChartTime,
} from "../../src/math/closedHours";
import {
  MAX_TIME_LABELS,
  niceTimeInterval,
  nextTimeTick,
  timeStep,
  timeTicks,
} from "../../src/math/intervals";

const HOUR = 3600;
const DAY = 24 * HOUR;
const PHONE = 330;
const TABLET = 900;

/** Local, like the labels. */
const at = (year: number, month: number, day = 1, hour = 0) =>
  new Date(year, month - 1, day, hour).getTime() / 1000;
/** Labels of a window, oldest first. */
const labels = (start: number, end: number, width: number, closed = null as Parameters<typeof timeTicks>[0], minGap = 60) => {
  const [from, to] = [toChartTime(closed, start), toChartTime(closed, end)];
  const step = timeStep(to - from, width, minGap, closed);
  return timeTicks(closed, from, to, step, (minGap / width) * (to - from))
    .ticks.filter(({ time }) => time > start && time < end)
    .map(({ time, starts }) => formatTimeTick(time, starts));
};

describe("niceTimeInterval", () => {
  it.each([
    [10, 2], [20, 5], [45, 10], [90, 15], [200, 30], [500, 60], [1200, 300], [3000, 600], [7200, 1800],
  ])("window %i -> %i", (windowSecs, expected) => {
    expect(niceTimeInterval(windowSecs)).toBe(expected);
  });
});

describe("timeStep", () => {
  // What the axis did before wider windows got steps of their own.
  it.each([
    [10, [2, 2, 2]], [15, [2, 4, 2]], [30, [5, 10, 5]], [60, [10, 20, 10]], [90, [15, 30, 15]],
    [120, [15, 30, 15]], [300, [30, 60, 30]], [600, [60, 120, 60]], [900, [300, 300, 300]],
    [1800, [300, 600, 300]], [3600, [600, 1200, 600]], [5400, [1800, 1800, 1800]], [7200, [1800, 1800, 1800]],
  ])("keeps the steps of a window of %i seconds", (windowSecs, [dense, phone, tablet]) => {
    expect(timeStep(windowSecs, PHONE, 30, null)).toBe(dense);
    expect(timeStep(windowSecs, PHONE, 60, null)).toBe(phone);
    expect(timeStep(windowSecs, TABLET, 60, null)).toBe(tablet);
  });

  it("leaves no window with few labels, or with more than there is room for", () => {
    for (let windowSecs = 2 * HOUR + 1; windowSecs < 1830 * DAY; windowSecs *= 1.03) {
      for (const width of [PHONE, TABLET]) {
        const step = timeStep(windowSecs, width, 60, null);
        const pxApart = (step / windowSecs) * width;
        expect(pxApart).toBeGreaterThanOrEqual(Math.max(60, width / MAX_TIME_LABELS));
        // At least two fit a phone and four a tablet, wherever the window starts.
        expect(windowSecs / step).toBeGreaterThan(width === PHONE ? 2.3 : 4);
      }
    }
  });
});

describe("timeTicks", () => {
  it.each([
    ["30 hours", at(2026, 3, 12, 9), at(2026, 3, 13, 15), ["12:00", "18:00", "13 Mar", "06:00", "12:00"]],
    ["5 days", at(2026, 3, 8, 14), at(2026, 3, 13, 13), ["9 Mar", "10 Mar", "11 Mar", "12 Mar", "13 Mar"]],
    ["two weeks", at(2026, 2, 26), at(2026, 3, 13, 1), ["Mar", "4 Mar", "7 Mar", "10 Mar", "13 Mar"]],
    ["a year end by the day", at(2026, 12, 29, 12), at(2027, 1, 2, 12), ["30 Dec", "31 Dec", "2027", "2 Jan"]],
    ["5 months", at(2025, 10, 15), at(2026, 3, 13), ["Nov", "Dec", "2026", "Feb", "Mar"]],
    ["16 months", at(2024, 11, 5), at(2026, 3, 13), ["2025", "Apr", "Jul", "Oct", "2026"]],
    ["5 years", at(2021, 3, 13), at(2026, 3, 13), ["2022", "2023", "2024", "2025", "2026"]],
  ])("says what starts at each label over %s", (_, start, end, expected) => {
    expect(labels(start, end, PHONE)).toEqual(expected);
  });

  const spans = [2, 3, 4, 6, 8].flatMap((day) => {
    // Sessions of 6.5 hours, and a weekend.
    const from = at(2026, 3, day, 21);
    return [{ from, to: at(2026, 3, day === 6 ? 9 : day + 1, 14) + HOUR / 2 }];
  });
  const closed = normalizeClosedHours([...spans, { from: at(2026, 3, 5, 21), to: at(2026, 3, 6, 14) + HOUR / 2 }]);

  // Every step there is, over windows that also cross month ends and clock changes.
  const steps = [2, 60, 1800, HOUR, 3 * HOUR, 12 * HOUR, DAY, 2 * DAY, 5 * DAY, 14 * DAY, 28 * DAY, 90 * DAY, 365 * DAY];
  it.each([["open all day", null, steps], ["closed at night", closed, [60, 1800, HOUR, DAY]]] as const)(
    "keeps the same ticks while the window scrolls, %s",
    (_, hours, all) => {
      for (const step of all) {
        const span = hours && step >= DAY ? 20 * HOUR : step * 5;
        const first = toChartTime(hours, at(2026, 3, 3, 15));
        const minSeconds = hours ? span / 5 : 0;
        let previous = timeTicks(hours, first, first + span, step, minSeconds);
        for (let k = 1; k < 150; k++) {
          const start = first + (k * span) / 37;
          const next = timeTicks(hours, start, start + span, step, minSeconds);
          // Within its bounds an answer stays right, so the axis asks once per tick.
          if (start >= previous.from && start + span <= previous.to) {
            const seen = ({ ticks }: typeof next) =>
              ticks.filter(({ time }) => toChartTime(hours, time) >= start && toChartTime(hours, time) <= start + span);
            expect(seen(next)).toEqual(seen(previous));
          } else {
            previous = next;
          }
          expect(next.from).toBeLessThanOrEqual(start);
          expect(next.to).toBeGreaterThanOrEqual(start + span);
        }
      }
    },
  );
});

describe("closed hours", () => {
  // Monday to Friday 14:30–21:00.
  const open = (day: number) => at(2026, 3, day, 14) + HOUR / 2;
  const close = (day: number) => at(2026, 3, day, 21);
  const weeks = [2, 9, 16, 23, 30].flatMap((monday) => [0, 1, 2, 3, 4].map((day) => monday + day));
  const nights = normalizeClosedHours(
    weeks.slice(1).map((day, i) => ({ from: close(weeks[i]), to: open(day) })),
  )!;
  const clock = (time: number) => new Date(time * 1000).toTimeString().slice(0, 5);

  it("steps over a weekend in one go, and never labels a closed time", () => {
    const from = toChartTime(nights, close(6) - 120);
    const { ticks } = timeTicks(nights, from, from + 240, 60, 0);
    const seen = ticks.map(({ time }) => time).filter((time) => time > close(6) - 200 && time < open(9) + 200);
    expect(seen.map(clock)).toEqual(expect.arrayContaining(["20:59", "14:30", "14:31"]));
    for (const { time } of ticks) expect(closedUntil(nights, time)).toBeNull();
  });

  it("drops the old session's last label when the new one's first would overlap it", () => {
    // 20:00 and 15:00 are 90 open minutes apart.
    const [from, to] = [toChartTime(nights, open(3)), toChartTime(nights, close(4))];
    const times = (minSeconds: number) => timeTicks(nights, from, to, HOUR, minSeconds).ticks.map(({ time }) => time);
    expect(times(HOUR)).toContain(at(2026, 3, 3, 20));
    const everyFour = timeTicks(nights, from, to, 4 * HOUR, 4 * HOUR).ticks.map(({ time }) => time);
    // 20:00 and the next day's 16:00 are 150.
    expect(everyFour).toContain(at(2026, 3, 4, 16));
    expect(everyFour).not.toContain(at(2026, 3, 3, 20));
  });

  it("names the day at the first label of a session", () => {
    expect(labels(open(3), close(4), PHONE, nights)).toEqual(["3 Mar", "18:00", "4 Mar", "18:00"]);
  });

  it("labels each session at its open, however short, once it has room for one label", () => {
    expect(labels(open(2) + 1, close(6), PHONE, nights)).toEqual(["3 Mar", "4 Mar", "5 Mar", "6 Mar"]);
    // Two weeks: every other one. A month: every fifth.
    expect(labels(open(2) + 1, close(13), PHONE, nights)).toEqual(["3 Mar", "5 Mar", "9 Mar", "11 Mar", "13 Mar"]);
    expect(labels(open(2) + 1, close(27), PHONE, nights)).toEqual(["3 Mar", "10 Mar", "17 Mar", "24 Mar"]);
    for (const { time } of timeTicks(nights, toChartTime(nights, open(3)), toChartTime(nights, close(27)), DAY, HOUR).ticks) {
      if (time < close(31)) expect(clock(time)).toBe("14:30");
    }
  });
});

it("labels months of a stock chart at their first session", () => {
  const spans = Array.from({ length: 180 }, (_, day) => day)
    .filter((day) => new Date(2026, 0, 1 + day).getDay() % 6 !== 0)
    .map((day, i, days) => ({ from: at(2026, 1, 1 + day, 21), to: at(2026, 1, 1 + (days[i + 1] ?? day + 1), 14) }));
  const closed = normalizeClosedHours(spans)!;
  expect(labels(at(2026, 1, 20, 15), at(2026, 6, 10, 15), PHONE, closed)).toEqual(["Feb", "Mar", "Apr", "May", "Jun"]);
  // The first of February and of March were Sundays.
  const { ticks } = timeTicks(closed, toChartTime(closed, at(2026, 1, 20, 15)), toChartTime(closed, at(2026, 3, 10, 15)), 28 * DAY, HOUR);
  expect(ticks.map(({ time }) => time)).toEqual(expect.arrayContaining([at(2026, 2, 2, 14), at(2026, 3, 2, 14)]));
});

// Jest has one time zone, so other ones get a process of their own.
describe("in other time zones", () => {
  const source = (file: string) =>
    ts.transpileModule(readFileSync(join(__dirname, "../../src/math", file), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
  const ticksIn = (zone: string, from: string, step: number, count: number): string[] => {
    const script = `
      const load = (code, deps) => { const module = { exports: {} }; new Function("module", "exports", "require", code)(module, module.exports, (n) => deps[n]); return module.exports; };
      const closed = load(${JSON.stringify(source("closedHours.ts"))}, {});
      const { nextTimeTick } = load(${JSON.stringify(source("intervals.ts"))}, { "./closedHours": closed });
      let time = new Date(${JSON.stringify(from)}).getTime() / 1000; const out = [];
      for (let i = 0; i < ${count}; i++) { time = nextTimeTick(time, ${step}); const d = new Date(time * 1000); out.push([d.getMonth() + 1, d.getDate(), d.getHours() + ":" + String(d.getMinutes()).padStart(2, "0")].join(" ")); }
      console.log(JSON.stringify(out));`;
    return JSON.parse(execFileSync(process.execPath, ["-e", script], { env: { ...process.env, TZ: zone }, encoding: "utf8" }));
  };

  it("starts a day at midnight there, also when the clocks change", () => {
    expect(ticksIn("America/New_York", "2026-03-07T12:00", DAY, 3)).toEqual(["3 8 0:00", "3 9 0:00", "3 10 0:00"]);
    expect(ticksIn("Asia/Kolkata", "2026-03-07T12:00", DAY, 2)).toEqual(["3 8 0:00", "3 9 0:00"]);
    // This day has no midnight.
    expect(ticksIn("America/Santiago", "2026-09-05T12:00", DAY, 2)).toEqual(["9 6 1:00", "9 7 0:00"]);
  });

  it("keeps to round hours over a clock change, and skips the one that is missing", () => {
    expect(ticksIn("America/New_York", "2026-03-07T23:30", 2 * HOUR, 4)).toEqual(["3 8 0:00", "3 8 4:00", "3 8 6:00", "3 8 8:00"]);
    expect(ticksIn("Europe/Berlin", "2026-10-24T23:30", HOUR, 5)).toEqual(["10 25 0:00", "10 25 1:00", "10 25 2:00", "10 25 3:00", "10 25 4:00"]);
    expect(ticksIn("Europe/Berlin", "2026-10-24T12:00", 12 * HOUR, 3)).toEqual(["10 25 0:00", "10 25 12:00", "10 26 0:00"]);
  });

  it("starts months and quarters on their first day", () => {
    expect(ticksIn("Asia/Kolkata", "2026-01-31T12:00", 28 * DAY, 3)).toEqual(["2 1 0:00", "3 1 0:00", "4 1 0:00"]);
    expect(ticksIn("America/New_York", "2026-02-10T12:00", 90 * DAY, 3)).toEqual(["4 1 0:00", "7 1 0:00", "10 1 0:00"]);
  });
});

it("leaves room before the first of a month", () => {
  const ticks: number[] = [];
  for (let time = at(2026, 1, 25); ticks.length < 24; ) ticks.push((time = nextTimeTick(time, 2 * DAY)));
  expect(ticks.map((time) => new Date(time * 1000).getDate())).toEqual([
    27, 29, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 1, 3, 5, 7, 9, 11, 13, 15,
  ]);
});

it("ends for times that are no date, also with closed hours", () => {
  const nights = normalizeClosedHours([{ from: at(2026, 3, 2, 21), to: at(2026, 3, 3, 14) }]);
  for (const time of [NaN, Infinity, -Infinity, 1e300, 1.8e15]) {
    for (const window of [60, 6 * HOUR, 5 * DAY, 400 * DAY, Infinity, NaN]) {
      for (const closed of [null, nights]) {
        const step = timeStep(window, PHONE, 60, closed);
        expect(timeTicks(closed, time - window, time, step, 60).ticks.length).toBeLessThanOrEqual(30);
      }
    }
  }
});
