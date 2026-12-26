import { describe, expect, test } from "bun:test";
import {
  dateKeyInTz,
  equitySessionAt,
  getCalendarDay,
  horizonCrossesClose,
  nyseHolidays,
  previousTradingDay,
  sessionBounds,
  sessionInfoFor,
  tradingDaysEndingAt,
  zonedTimeToUtc,
} from "./marketCalendar";

describe("NYSE market calendar and session state machine", () => {
  test("holidays: Christmas 2026, Juneteenth observed, New Year's on Saturday not observed, Good Friday", () => {
    const h2026 = nyseHolidays(2026);
    expect(h2026.get("2026-12-25")).toContain("Christmas");
    expect(h2026.get("2026-12-26")).toBeUndefined();
    // 2027 New Year's Day is a Friday
    expect(h2027Has("2027-01-01")).toBe(true);
    function h2027Has(d: string) {
      return nyseHolidays(2027).has(d);
    }
    // 2028 New Year's Day falls on Saturday -> not observed on Dec 31 2027
    expect(nyseHolidays(2028).has("2027-12-31")).toBe(false);
    expect(nyseHolidays(2028).has("2028-01-01")).toBe(false);
    // Juneteenth 2027 is Saturday -> observed Friday Jun 18
    expect(nyseHolidays(2027).get("2027-06-18")).toContain("Juneteenth");
    // Good Friday 2026 is April 3
    expect(h2026.get("2026-04-03")).toBe("Good Friday");
  });

  test("early closes: day after Thanksgiving and Christmas Eve", () => {
    expect(getCalendarDay("2026-11-27").earlyClose).toBe(true);
    expect(getCalendarDay("2026-11-27").close).toBe("13:00");
    expect(getCalendarDay("2026-12-24").earlyClose).toBe(true);
    expect(getCalendarDay("2026-12-24").close).toBe("13:00");
    expect(getCalendarDay("2026-12-23").earlyClose).toBe(false);
    expect(getCalendarDay("2026-12-23").close).toBe("16:00");
  });

  test("weekends and holidays are not trading days; previous/next trading day navigation", () => {
    expect(getCalendarDay("2026-12-26").isTradingDay).toBe(false);
    expect(previousTradingDay("2026-12-26")).toBe("2026-12-24");
    expect(previousTradingDay("2026-07-06")).toBe("2026-07-02");
    expect(tradingDaysEndingAt("2026-12-26", 3)).toEqual(["2026-12-22", "2026-12-23", "2026-12-24"]);
  });

  test("DST-aware wall-clock conversion", () => {
    // 2026 DST starts Mar 8, ends Nov 1.
    expect(zonedTimeToUtc("2026-03-06", "09:30", "America/New_York")).toBe(Date.UTC(2026, 2, 6, 14, 30));
    expect(zonedTimeToUtc("2026-03-09", "09:30", "America/New_York")).toBe(Date.UTC(2026, 2, 9, 13, 30));
    expect(zonedTimeToUtc("2026-10-30", "09:30", "America/New_York")).toBe(Date.UTC(2026, 9, 30, 13, 30));
    expect(zonedTimeToUtc("2026-11-02", "09:30", "America/New_York")).toBe(Date.UTC(2026, 10, 2, 14, 30));
    expect(dateKeyInTz(Date.UTC(2026, 2, 9, 13, 30), "America/New_York")).toBe("2026-03-09");
  });

  test("regular session phases: pre-market, open, post, closed; extended only when entitled", () => {
    const est = (date: string, hhmm: string) => zonedTimeToUtc(date, hhmm, "America/New_York");
    // Regular day 2026-12-23 (Wed)
    const pre = equitySessionAt(est("2026-12-23", "08:00"), false);
    expect(pre.phase).toBe("closed");
    expect(pre.marketStatus).toBe("closed");
    expect(pre.nextOpen).toBe(est("2026-12-23", "09:30"));
    expect(pre.nextClose).toBe(est("2026-12-23", "16:00"));
    const preExt = equitySessionAt(est("2026-12-23", "08:00"), true);
    expect(preExt.phase).toBe("pre");
    expect(preExt.sessionLabel).toBe("PRE");
    expect(preExt.isRegularOpen).toBe(false);
    const open = equitySessionAt(est("2026-12-23", "10:30"), false);
    expect(open.phase).toBe("open");
    expect(open.sessionLabel).toBe("RTH");
    expect(open.isRegularOpen).toBe(true);
    expect(open.nextClose).toBe(est("2026-12-23", "16:00"));
    const post = equitySessionAt(est("2026-12-23", "16:30"), false);
    expect(post.phase).toBe("closed");
    expect(post.nextOpen).toBe(est("2026-12-24", "09:30"));
    const postExt = equitySessionAt(est("2026-12-23", "16:30"), true);
    expect(postExt.phase).toBe("post");
    expect(postExt.sessionLabel).toBe("AH");
    const closed = equitySessionAt(est("2026-12-23", "21:00"), true);
    expect(closed.phase).toBe("closed");
    expect(closed.nextOpen).toBe(est("2026-12-24", "09:30"));
  });

  test("early close day sessions end at 13:00 ET; next open skips holiday", () => {
    const est = (date: string, hhmm: string) => zonedTimeToUtc(date, hhmm, "America/New_York");
    const b = sessionBounds("2026-12-24");
    expect(b.earlyClose).toBe(true);
    expect(b.close).toBe(est("2026-12-24", "13:00"));
    expect(b.postClose).toBe(est("2026-12-24", "17:00"));
    expect(equitySessionAt(est("2026-12-24", "12:59"), false).phase).toBe("open");
    const after = equitySessionAt(est("2026-12-24", "13:01"), false);
    expect(after.phase).toBe("closed");
    expect(after.nextOpen).toBe(est("2026-12-28", "09:30"));
    const holiday = equitySessionAt(est("2026-12-25", "11:00"), true);
    expect(holiday.phase).toBe("closed");
    expect(holiday.nextOpen).toBe(est("2026-12-28", "09:30"));
  });

  test("crypto is 24/7 with UTC day boundary and never closed", () => {
    const ts = Date.UTC(2026, 11, 26, 13, 0);
    const info = sessionInfoFor("crypto_spot:BTC-USD", "crypto_spot", ts, { assetClass: "crypto_spot", freshness: "live", extendedEntitled: true }, "America/New_York");
    expect(info.phase).toBe("24/7");
    expect(info.sessionLabel).toBe("24/7");
    expect(info.isOpen).toBe(true);
    expect(info.nextClose).toBe(Date.UTC(2026, 11, 27, 0, 0));
    expect(horizonCrossesClose(ts, 60)).toBe(true); // horizon helper is equity-specific; crypto guard is at call site
  });

  test("equity session info labels and horizon-crosses-close guard", () => {
    const est = (date: string, hhmm: string) => zonedTimeToUtc(date, hhmm, "America/New_York");
    const info = sessionInfoFor("us_equity:SPY", "us_equity", est("2026-12-23", "10:30"), { assetClass: "us_equity", freshness: "live", extendedEntitled: false, lastUpdate: est("2026-12-23", "10:30") });
    expect(info.sessionLabel).toBe("RTH");
    expect(info.isRegularOpen).toBe(true);
    expect(info.lastUpdate).toBe(est("2026-12-23", "10:30"));
    // 15:50 + 15m crosses 16:00 close
    expect(horizonCrossesClose(est("2026-12-23", "15:50"), 15)).toBe(true);
    expect(horizonCrossesClose(est("2026-12-23", "15:40"), 15)).toBe(false);
    // Early close day: 12:50 + 15m crosses 13:00
    expect(horizonCrossesClose(est("2026-12-24", "12:50"), 15)).toBe(true);
    expect(horizonCrossesClose(est("2026-12-26", "10:00"), 5)).toBe(true);
  });
});
