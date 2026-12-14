/**
 * Kosovo's official holidays (Law No. 03/L-064 on Official Holidays, Art. 2 and 4),
 * read from the law's text (kosovo-tax reference.md section 8):
 * 1 and 2 January, 7 January (Orthodox Christmas), 17 February, 9 April,
 * 1 May, 9 May, 25 December, Catholic and Orthodox Easter Monday, and the first
 * day of Eid al-Fitr and of Eid al-Adha. A holiday on a Saturday or Sunday makes
 * the next working day a day off (Art. 4).
 *
 * The two Eids follow the Islamic calendar: the Government's yearly calendar of
 * holidays (Art. 5.3) sets their day, so they are not worked out here. Leave
 * taken over an Eid: lower the days by hand.
 */

const FIXED = ['01-01', '01-02', '01-07', '02-17', '04-09', '05-01', '05-09', '12-25'];

const iso = (date: Date) => date.toISOString().slice(0, 10);
const utc = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day));
const addDays = (day: string, days: number) => iso(new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000));
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

/** Catholic Easter Sunday (Gregorian computus). */
export function catholicEaster(year: number): string {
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
  return iso(utc(year, month, day));
}

/** Orthodox Easter Sunday: the Julian computus, moved to the Gregorian calendar (+13 days, right for 1900-2099). */
export function orthodoxEaster(year: number): string {
  const a = year % 4;
  const b = year % 7;
  const c = year % 19;
  const d = (19 * c + 15) % 30;
  const e = (2 * a + 4 * b - d + 34) % 7;
  const month = Math.floor((d + e + 114) / 31);
  const day = ((d + e + 114) % 31) + 1;
  return addDays(iso(utc(year, month, day)), 13);
}

const cache = new Map<number, Set<string>>();

/** The year's days off for official holidays (Eids left out), with the weekday that replaces a weekend holiday. */
export function holidaysOf(year: number): Set<string> {
  const known = cache.get(year);
  if (known) return known;
  const days = [...FIXED.map((monthDay) => `${year}-${monthDay}`), addDays(catholicEaster(year), 1), addDays(orthodoxEaster(year), 1)].sort();
  const off = new Set(days);
  for (const day of days) {
    if (weekday(day) !== 0 && weekday(day) !== 6) continue;
    let next = addDays(day, 1);
    while (weekday(next) === 0 || weekday(next) === 6 || off.has(next)) next = addDays(next, 1);
    off.add(next);
  }
  cache.set(year, off);
  return off;
}

export function isHoliday(day: string): boolean {
  return holidaysOf(Number(day.slice(0, 4))).has(day);
}
