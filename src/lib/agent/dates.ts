import type { TmsSlot } from "@/lib/tms";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const ALLOWED_SLOTS: readonly TmsSlot[] = [
  "morning",
  "afternoon",
  "evening",
] as const;

export interface IstDateInfo {
  date: string; // YYYY-MM-DD in IST
  dayOfWeek: number; // 0 = Sunday ... 6 = Saturday
  isSunday: boolean;
  offsetFromToday: number;
}

/**
 * Formats an instant as YYYY-MM-DD in Asia/Kolkata (IST, UTC+5:30).
 * Uses fixed offset math (India has no DST) so it behaves identically on every server TZ.
 */
export function getIstDateString(instant: Date = new Date()): string {
  const ist = new Date(instant.getTime() + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const month = String(ist.getUTCMonth() + 1).padStart(2, "0");
  const day = String(ist.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function getIstDayOfWeek(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return -1;
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function addDaysToIstDate(baseDateStr: string, offsetDays: number): string {
  const [y, m, d] = baseDateStr.split("-").map(Number);
  if (!y || !m || !d) {
    throw new Error(`Invalid date string: ${baseDateStr}`);
  }
  const shifted = new Date(Date.UTC(y, m - 1, d) + offsetDays * MS_PER_DAY);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function diffDaysIst(fromDateStr: string, toDateStr: string): number {
  const [y1, m1, d1] = fromDateStr.split("-").map(Number);
  const [y2, m2, d2] = toDateStr.split("-").map(Number);
  if (!y1 || !m1 || !d1 || !y2 || !m2 || !d2) return NaN;
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t2 - t1) / MS_PER_DAY);
}

/**
 * Returns all allowed re-attempt dates from today to +3 days ahead (IST), excluding Sundays.
 */
export function getAllowedDeliveryDates(now: Date = new Date()): IstDateInfo[] {
  const today = getIstDateString(now);
  const allowed: IstDateInfo[] = [];

  for (let offset = 0; offset <= 3; offset++) {
    const date = addDaysToIstDate(today, offset);
    const dayOfWeek = getIstDayOfWeek(date);
    if (dayOfWeek !== 0) {
      allowed.push({
        date,
        dayOfWeek,
        isSunday: false,
        offsetFromToday: offset,
      });
    }
  }
  return allowed;
}

export interface DateValidationResult {
  allowed: boolean;
  date: string;
  reason?: "invalid_format" | "past" | "too_far" | "sunday";
  nearestAllowedDates: string[];
}

/**
 * Validates a YYYY-MM-DD date against the rule:
 * today to 3 days ahead in IST, no Sundays.
 */
export function validateDeliveryDate(
  dateStr: string,
  now: Date = new Date(),
): DateValidationResult {
  const allowedDates = getAllowedDeliveryDates(now).map((d) => d.date);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return {
      allowed: false,
      date: dateStr,
      reason: "invalid_format",
      nearestAllowedDates: allowedDates,
    };
  }

  const today = getIstDateString(now);
  const offset = diffDaysIst(today, dateStr);
  const [y, m, d] = dateStr.split("-").map(Number);
  const roundTrip =
    y && m && d ? addDaysToIstDate(`${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`, 0) : "";

  if (!Number.isFinite(offset) || roundTrip !== dateStr) {
    return {
      allowed: false,
      date: dateStr,
      reason: "invalid_format",
      nearestAllowedDates: allowedDates,
    };
  }

  if (offset < 0) {
    return {
      allowed: false,
      date: dateStr,
      reason: "past",
      nearestAllowedDates: allowedDates,
    };
  }

  if (offset > 3) {
    return {
      allowed: false,
      date: dateStr,
      reason: "too_far",
      nearestAllowedDates: allowedDates,
    };
  }

  if (getIstDayOfWeek(dateStr) === 0) {
    return {
      allowed: false,
      date: dateStr,
      reason: "sunday",
      nearestAllowedDates: allowedDates,
    };
  }

  return {
    allowed: true,
    date: dateStr,
    nearestAllowedDates: allowedDates,
  };
}

export function resolveDayOffset(
  dayOffset: number,
  now: Date = new Date(),
): DateValidationResult {
  const today = getIstDateString(now);
  const target = addDaysToIstDate(today, Math.trunc(dayOffset));
  return validateDeliveryDate(target, now);
}

export function isValidSlot(slot: unknown): slot is TmsSlot {
  return (
    typeof slot === "string" &&
    (ALLOWED_SLOTS as readonly string[]).includes(slot)
  );
}
