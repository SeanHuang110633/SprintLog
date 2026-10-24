import type { DateOnly } from './types';

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TAIPEI_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export type DateRange = Readonly<{ startDate: DateOnly; endDate: DateOnly }>;

/** Validate a calendar date without interpreting it in UTC or the device timezone. */
export function isValidDateOnly(value: string): boolean {
  const match = DATE_ONLY_PATTERN.exec(value);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;

  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}

function calendarDate(value: DateOnly): Date {
  if (!isValidDateOnly(value)) throw new RangeError(`無效日期：${value}`);
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  return date;
}

function formatCalendarDate(date: Date): DateOnly {
  if (!Number.isFinite(date.getTime())) throw new RangeError('日期超出支援範圍');
  const year = date.getUTCFullYear();
  if (year < 1 || year > 9999) throw new RangeError('日期超出支援範圍');
  return `${String(year).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

/** Convert an explicit instant to the calendar date in Asia/Taipei. */
export function toTaipeiDateOnly(instant: Date): DateOnly {
  if (!Number.isFinite(instant.getTime())) throw new RangeError('無效時間點');
  const parts = TAIPEI_FORMATTER.formatToParts(instant);
  const part = (type: string) => parts.find((item) => item.type === type)?.value;
  const year = part('year');
  const month = part('month');
  const day = part('day');
  if (!year || !month || !day) throw new RangeError('無法取得台北日期');
  const value = `${year.padStart(4, '0')}-${month}-${day}`;
  if (!isValidDateOnly(value)) throw new RangeError('台北日期超出支援範圍');
  return value;
}

/** Date-only arithmetic uses UTC calendar fields, never a local or UTC parse of YYYY-MM-DD. */
export function addCalendarDays(value: DateOnly, amount: number): DateOnly {
  if (!Number.isSafeInteger(amount)) throw new RangeError('日期位移必須是安全整數');
  const date = calendarDate(value);
  date.setUTCDate(date.getUTCDate() + amount);
  return formatCalendarDate(date);
}

/** Monday through Sunday, including both endpoints. */
export function getWeekRange(value: DateOnly): DateRange {
  const weekday = calendarDate(value).getUTCDay();
  const daysSinceMonday = (weekday + 6) % 7;
  return {
    startDate: addCalendarDays(value, -daysSinceMonday),
    endDate: addCalendarDays(value, 6 - daysSinceMonday),
  };
}

export function isDateWithinRange(value: DateOnly, range: DateRange): boolean {
  return value >= range.startDate && value <= range.endDate;
}
