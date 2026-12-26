import type { AssetClass, DataFreshness, MarketPhase, MarketStatus, SessionInfo, SessionLabel } from "@livetrader/contracts";

export interface CalendarDay {
  date: string;
  isTradingDay: boolean;
  holiday?: string;
  /** Regular open/close in ET clock strings */
  open: string;
  close: string;
  earlyClose: boolean;
  /** Extended-hours bounds (ET clock strings) */
  preOpen: string;
  postClose: string;
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();
function getDtf(tz: string): Intl.DateTimeFormat {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    dtfCache.set(tz, f);
  }
  return f;
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function zonedParts(ts: number, tz: string): ZonedParts {
  const parts = getDtf(tz).formatToParts(new Date(ts));
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour") % 24, minute: get("minute"), second: get("second") };
}

export function dateKeyInTz(ts: number, tz: string): string {
  const p = zonedParts(ts, tz);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

export function tzOffsetMs(tz: string, ts: number): number {
  const p = zonedParts(ts, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ts / 1000) * 1000;
}

/** Convert a wall-clock time in an IANA zone to UTC epoch ms (DST-aware). */
export function zonedTimeToUtc(dateStr: string, hhmm: string, tz: string): number {
  const [y, m, d] = dateStr.split("-").map(Number) as [number, number, number];
  const [hh, mm] = hhmm.split(":").map(Number) as [number, number];
  const guess = Date.UTC(y, m - 1, d, hh, mm, 0, 0);
  const offset1 = tzOffsetMs(tz, guess);
  const ts1 = guess - offset1;
  const offset2 = tzOffsetMs(tz, ts1);
  return guess - offset2;
}

function easterSunday(year: number): Date {
  // Anonymous Gregorian algorithm (Meeus/Jones/Butcher)
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}
function ymd(d: Date): string {
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}
function weekdayUtc(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0 Sun .. 6 Sat
}
function addDaysUtc(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number) as [number, number, number];
  return ymd(new Date(Date.UTC(y, m - 1, d + days)));
}
function nthWeekday(year: number, month: number, weekday: number, nth: number): string {
  // month 1..12, weekday 0=Sun..6=Sat
  const first = new Date(Date.UTC(year, month - 1, 1));
  const firstWd = first.getUTCDay();
  const day = 1 + ((weekday - firstWd + 7) % 7) + (nth - 1) * 7;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}
function lastWeekday(year: number, month: number, weekday: number): string {
  const last = new Date(Date.UTC(year, month, 0));
  const back = (last.getUTCDay() - weekday + 7) % 7;
  return `${year}-${pad2(month)}-${pad2(last.getUTCDate() - back)}`;
}

/** Observed fixed-date holiday: Sat -> Friday, Sun -> Monday (NYSE rule). */
function observed(dateStr: string): string {
  const wd = weekdayUtc(dateStr);
  if (wd === 6) return addDaysUtc(dateStr, -1);
  if (wd === 0) return addDaysUtc(dateStr, 1);
  return dateStr;
}

/** NYSE holiday map for a year (does not include unscheduled closures such as days of mourning). */
export function nyseHolidays(year: number): Map<string, string> {
  const holidays = new Map<string, string>();
  // New Year's Day: Saturday New Year's is not observed by NYSE.
  const nyd = `${year}-01-01`;
  const nydWd = weekdayUtc(nyd);
  if (nydWd === 0) holidays.set(`${year}-01-02`, "New Year's Day (observed)");
  else if (nydWd !== 6) holidays.set(nyd, "New Year's Day");
  holidays.set(nthWeekday(year, 1, 1, 3), "Martin Luther King Jr. Day");
  holidays.set(nthWeekday(year, 2, 1, 3), "Washington's Birthday");
  const easter = easterSunday(year);
  const goodFriday = new Date(easter.getTime() - 2 * 86_400_000);
  holidays.set(ymd(goodFriday), "Good Friday");
  holidays.set(lastWeekday(year, 5, 1), "Memorial Day");
  if (year >= 2022) holidays.set(observed(`${year}-06-19`), "Juneteenth");
  const july4 = observed(`${year}-07-04`);
  holidays.set(july4, "Independence Day");
  holidays.set(nthWeekday(year, 9, 1, 1), "Labor Day");
  holidays.set(nthWeekday(year, 11, 4, 4), "Thanksgiving Day");
  holidays.set(observed(`${year}-12-25`), "Christmas Day");
  return holidays;
}

function earlyCloseDates(year: number): Set<string> {
  const set = new Set<string>();
  const holidays = nyseHolidays(year);
  const wd = (d: string) => weekdayUtc(d);
  const isTrading = (d: string) => wd(d) >= 1 && wd(d) <= 5 && !holidays.has(d);
  // Day after Thanksgiving
  const thanksgiving = nthWeekday(year, 11, 4, 4);
  const blackFriday = addDaysUtc(thanksgiving, 1);
  if (isTrading(blackFriday)) set.add(blackFriday);
  // Christmas Eve when it is a trading weekday
  const dec24 = `${year}-12-24`;
  if (isTrading(dec24)) set.add(dec24);
  // July 3 when it is Mon-Thu and a trading day (July 4 observed on Fri when it falls Sat, so skip)
  const jul3 = `${year}-07-03`;
  if (isTrading(jul3) && wd(jul3) >= 1 && wd(jul3) <= 4) set.add(jul3);
  return set;
}

const calendarCache = new Map<string, CalendarDay>();

export function getCalendarDay(dateStr: string): CalendarDay {
  const cached = calendarCache.get(dateStr);
  if (cached) return cached;
  const [y] = dateStr.split("-").map(Number) as [number];
  const wd = weekdayUtc(dateStr);
  const holidays = nyseHolidays(y);
  const holiday = holidays.get(dateStr);
  const isWeekday = wd >= 1 && wd <= 5;
  const isTradingDay = isWeekday && !holiday;
  const early = isTradingDay && earlyCloseDates(y).has(dateStr);
  const day: CalendarDay = {
    date: dateStr,
    isTradingDay,
    holiday,
    open: "09:30",
    close: early ? "13:00" : "16:00",
    earlyClose: early,
    preOpen: "04:00",
    postClose: early ? "17:00" : "20:00",
  };
  calendarCache.set(dateStr, day);
  return day;
}

export function nextTradingDay(dateStr: string): string {
  let d = addDaysUtc(dateStr, 1);
  for (let i = 0; i < 30; i++) {
    if (getCalendarDay(d).isTradingDay) return d;
    d = addDaysUtc(d, 1);
  }
  return d;
}

export function previousTradingDay(dateStr: string): string {
  let d = addDaysUtc(dateStr, -1);
  for (let i = 0; i < 30; i++) {
    if (getCalendarDay(d).isTradingDay) return d;
    d = addDaysUtc(d, -1);
  }
  return d;
}

/** Up to `count` trading days ending with (and including, if trading) `dateStr`, ascending. */
export function tradingDaysEndingAt(dateStr: string, count: number): string[] {
  const out: string[] = [];
  let d = dateStr;
  for (let i = 0; i < count + 40 && out.length < count; i++) {
    if (getCalendarDay(d).isTradingDay) out.push(d);
    d = addDaysUtc(d, -1);
  }
  return out.reverse();
}

export function tradingDaysStartingAt(dateStr: string, count: number): string[] {
  const out: string[] = [];
  let d = dateStr;
  for (let i = 0; i < count + 40 && out.length < count; i++) {
    if (getCalendarDay(d).isTradingDay) out.push(d);
    d = addDaysUtc(d, 1);
  }
  return out;
}

/** Session boundary metadata for a specific ET date. */
export interface SessionBounds {
  date: string;
  preOpen: number;
  open: number;
  close: number;
  postClose: number;
  earlyClose: boolean;
  isTradingDay: boolean;
}

export function sessionBounds(dateStr: string, tz = "America/New_York"): SessionBounds {
  const day = getCalendarDay(dateStr);
  return {
    date: dateStr,
    preOpen: zonedTimeToUtc(dateStr, day.preOpen, tz),
    open: zonedTimeToUtc(dateStr, day.open, tz),
    close: zonedTimeToUtc(dateStr, day.close, tz),
    postClose: zonedTimeToUtc(dateStr, day.postClose, tz),
    earlyClose: day.earlyClose,
    isTradingDay: day.isTradingDay,
  };
}

export interface SessionContext {
  assetClass: AssetClass;
  freshness: DataFreshness;
  extendedEntitled: boolean;
  lastUpdate?: number | null;
  stale?: boolean;
  staleSince?: number | null;
  note?: string;
}

export interface EquitySession {
  phase: MarketPhase;
  marketStatus: MarketStatus;
  sessionLabel: SessionLabel;
  isOpen: boolean;
  isRegularOpen: boolean;
  nextOpen: number | null;
  nextClose: number | null;
  boundsToday: SessionBounds | null;
}

/** Equity session phase from the NYSE calendar (extended hours only when entitled). */
export function equitySessionAt(nowMs: number, extendedEntitled: boolean, tz = "America/New_York"): EquitySession {
  const today = dateKeyInTz(nowMs, tz);
  const day = getCalendarDay(today);
  if (!day.isTradingDay) {
    const next = nextTradingDay(today);
    const nb = sessionBounds(next, tz);
    return { phase: "closed", marketStatus: "closed", sessionLabel: "CLOSED", isOpen: false, isRegularOpen: false, nextOpen: nb.open, nextClose: nb.close, boundsToday: null };
  }
  const b = sessionBounds(today, tz);
  if (nowMs >= b.open && nowMs < b.close) {
    return { phase: "open", marketStatus: "open", sessionLabel: "RTH", isOpen: true, isRegularOpen: true, nextOpen: null, nextClose: b.close, boundsToday: b };
  }
  // Next regular open
  let nextOpen: number;
  if (nowMs < b.open) nextOpen = b.open;
  else nextOpen = sessionBounds(nextTradingDay(today), tz).open;
  const nextClose = nowMs < b.close ? b.close : sessionBounds(nextTradingDay(today), tz).close;

  if (extendedEntitled && nowMs >= b.preOpen && nowMs < b.open) {
    return { phase: "pre", marketStatus: "pre", sessionLabel: "PRE", isOpen: true, isRegularOpen: false, nextOpen: b.open, nextClose: b.close, boundsToday: b };
  }
  if (extendedEntitled && nowMs >= b.close && nowMs < b.postClose) {
    return { phase: "post", marketStatus: "post", sessionLabel: "AH", isOpen: true, isRegularOpen: false, nextOpen, nextClose, boundsToday: b };
  }
  return { phase: "closed", marketStatus: "closed", sessionLabel: "CLOSED", isOpen: false, isRegularOpen: false, nextOpen, nextClose, boundsToday: b };
}

export function sessionInfoFor(instrumentId: string, instrumentAssetClass: AssetClass, nowMs: number, ctx: SessionContext, tz = "America/New_York"): SessionInfo {
  if (instrumentAssetClass === "crypto_spot") {
    // Next UTC day boundary
    const nextDay = (Math.floor(nowMs / 86_400_000) + 1) * 86_400_000;
    return {
      instrumentId,
      phase: "24/7",
      marketStatus: "open",
      sessionLabel: "24/7",
      isOpen: true,
      isRegularOpen: true,
      nextOpen: null,
      nextClose: nextDay,
      lastUpdate: ctx.lastUpdate ?? null,
      timezone: "UTC",
      extendedEntitled: true,
      stale: ctx.stale,
      staleSince: ctx.staleSince ?? null,
      note: ctx.note,
    };
  }
  const s = equitySessionAt(nowMs, ctx.extendedEntitled, tz);
  return {
    instrumentId,
    phase: s.phase,
    marketStatus: s.marketStatus,
    sessionLabel: s.sessionLabel,
    isOpen: s.isOpen,
    isRegularOpen: s.isRegularOpen,
    nextOpen: s.nextOpen,
    nextClose: s.nextClose,
    lastUpdate: ctx.lastUpdate ?? null,
    timezone: tz,
    extendedEntitled: ctx.extendedEntitled,
    stale: ctx.stale,
    staleSince: ctx.staleSince ?? null,
    note: ctx.note,
  };
}

/** True when a horizon starting at `asOf` (close time of anchor bar) would cross the regular session close. */
export function horizonCrossesClose(asOfMs: number, horizonMinutes: number, tz = "America/New_York"): boolean {
  const date = dateKeyInTz(asOfMs, tz);
  const day = getCalendarDay(date);
  if (!day.isTradingDay) return true;
  const b = sessionBounds(date, tz);
  if (asOfMs >= b.close) return true;
  return asOfMs + horizonMinutes * 60_000 > b.close;
}

/** True when the given timestamp is inside the regular session for the instrument. */
export function isRegularSessionAt(assetClass: AssetClass, ts: number, tz = "America/New_York"): boolean {
  if (assetClass === "crypto_spot") return true;
  return equitySessionAt(ts, false, tz).isRegularOpen;
}

/** Minutes since regular open and minutes until regular close (null for crypto). */
export function sessionClock(assetClass: AssetClass, ts: number, tz = "America/New_York"): { minutesSinceOpen: number | null; minutesUntilClose: number | null } {
  if (assetClass === "crypto_spot") return { minutesSinceOpen: null, minutesUntilClose: null };
  const date = dateKeyInTz(ts, tz);
  const day = getCalendarDay(date);
  if (!day.isTradingDay) return { minutesSinceOpen: null, minutesUntilClose: null };
  const b = sessionBounds(date, tz);
  return {
    minutesSinceOpen: Math.floor((ts - b.open) / 60_000),
    minutesUntilClose: Math.floor((b.close - ts) / 60_000),
  };
}
