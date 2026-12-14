import { isHoliday } from './holidays.js';

/**
 * Annual leave, from the text of Kosovo's Labour Law (No. 03/L-212):
 * - at least 4 weeks (20 working days) a year, plus one day for each full five
 *   years of service (Art. 32.1-32.2);
 * - an official holiday on a working day is not a leave day (Art. 34.1);
 * - a year's leave must be used by 30 June of the next year (Art. 37.6): what is
 *   left then lapses. Days the employer kept someone from taking (Art. 38.2)
 *   go back in as a correction.
 * 4VD earns it month by month, a twelfth of the year's days for each whole
 * month worked (at least the 1.5 days a month of Art. 36), so a new starter or
 * a leaver gets their share. Days taken use the oldest year's days first.
 */

const round1 = (value: number) => Math.round(value * 10) / 10;

const addMonths = (day: string, months: number): string => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
};

/** Full years between two days. */
export function yearsOfService(startedOn: string, on: string): number {
  let years = Number(on.slice(0, 4)) - Number(startedOn.slice(0, 4));
  if (on.slice(5) < startedOn.slice(5)) years -= 1;
  return Math.max(0, years);
}

/** The year's leave days on a day: the contract's days plus one for each full five years. */
export function yearlyDays(baseDays: number, startedOn: string, on: string): number {
  return baseDays + Math.floor(yearsOfService(startedOn, on) / 5);
}

/** Days earned from the first day of work up to a day (or the day they left, if earlier). */
export function earnedDays(baseDays: number, startedOn: string, leftOn: string | null, upTo: string): number {
  const end = leftOn && leftOn < upTo ? leftOn : upTo;
  let earned = 0;
  // Each whole month worked: the month from the start day to the day before the same date next month.
  for (let months = 1; months <= 1200; months += 1) {
    const lastDay = addDays(addMonths(startedOn, months), -1);
    if (lastDay > end) break;
    earned += yearlyDays(baseDays, startedOn, lastDay) / 12;
  }
  return round1(earned);
}

function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Working days from one day to another, both included: Monday to Friday less official holidays. A starting figure the person can change. */
export function workingDays(from: string, to: string): number {
  let count = 0;
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6 && !isHoliday(day)) count += 1;
    if (count > 400) break;
  }
  return count;
}

export interface LeaveBalance {
  /** The year's days now (the contract's days plus the years-of-service days). */
  yearly: number;
  earned: number;
  taken: number;
  /** Corrections: an opening balance, days paid out (negative) or days given. */
  adjusted: number;
  /** Days not used by 30 June of the year after they were earned. */
  lapsed: number;
  balance: number;
}

export function leaveBalance(
  employee: { leaveDays: number; startedOn: string; leftOn: string | null },
  entries: Array<{ kind: 'taken' | 'adjust'; days: number; from?: string }>,
  on: string,
): LeaveBalance {
  const earned = earnedDays(employee.leaveDays, employee.startedOn, employee.leftOn, on);
  const taken = round1(entries.filter((entry) => entry.kind === 'taken').reduce((sum, entry) => sum + entry.days, 0));
  const adjusted = round1(entries.filter((entry) => entry.kind === 'adjust').reduce((sum, entry) => sum + entry.days, 0));
  const lapsed = lapsedDays(employee, entries, on);
  return {
    yearly: yearlyDays(employee.leaveDays, employee.startedOn, employee.leftOn && employee.leftOn < on ? employee.leftOn : on),
    earned,
    taken,
    adjusted,
    lapsed,
    balance: round1(earned + adjusted - taken - lapsed),
  };
}

/**
 * Days that lapsed by a day: each calendar year's earned days (and days given
 * in it) not used by 30 June of the next year. Days taken use the oldest year
 * first; an entry with no date counts from the first day of work. Nothing lapses
 * after someone leaves: what is left then is paid out (Art. 32.5).
 */
export function lapsedDays(
  employee: { leaveDays: number; startedOn: string; leftOn: string | null },
  entries: Array<{ kind: 'taken' | 'adjust'; days: number; from?: string }>,
  on: string,
): number {
  const until = employee.leftOn && employee.leftOn < on ? employee.leftOn : on;
  const events: Array<{ day: string; days: number }> = [];
  for (let months = 1; months <= 1200; months += 1) {
    const lastDay = addDays(addMonths(employee.startedOn, months), -1);
    if (lastDay > until) break;
    events.push({ day: lastDay, days: yearlyDays(employee.leaveDays, employee.startedOn, lastDay) / 12 });
  }
  for (const entry of entries) {
    const day = entry.from ?? employee.startedOn;
    if (day > until) continue;
    events.push({ day, days: entry.kind === 'taken' ? -entry.days : entry.days });
  }
  // Earned before used on the same day.
  events.sort((a, b) => a.day.localeCompare(b.day) || b.days - a.days);
  const left = new Map<number, number>();
  let owed = 0;
  let lapsed = 0;
  const lapseBefore = (day: string) => {
    for (const [year, days] of left) {
      if (`${year + 1}-06-30` < day) {
        lapsed += days;
        left.delete(year);
      }
    }
  };
  for (const event of events) {
    lapseBefore(event.day);
    if (event.days >= 0) {
      const paid = Math.min(owed, event.days);
      owed -= paid;
      const year = Number(event.day.slice(0, 4));
      left.set(year, (left.get(year) ?? 0) + event.days - paid);
    } else {
      let use = -event.days;
      for (const year of [...left.keys()].sort((a, b) => a - b)) {
        const take = Math.min(use, left.get(year)!);
        left.set(year, left.get(year)! - take);
        use -= take;
        if (use <= 0) break;
      }
      owed += use;
    }
  }
  lapseBefore(until);
  return round1(lapsed);
}
