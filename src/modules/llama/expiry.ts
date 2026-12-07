import { PASSPORT_EXPIRY_WARNING_DAYS } from "@/modules/llama/types";

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** UTC midnight for a YYYY-MM-DD string, or null when it is not a real calendar day. */
export function parseIsoDay(value: string): number | null {
  const match = ISO_DAY.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = Date.UTC(year, month - 1, day);
  const check = new Date(utc);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return utc;
}

export type PassportExpiry = "expired" | "soon" | null;

/**
 * Flags a passport date for a person to review. Expired and within the warning window both flag.
 * An unparseable date does not flag. This is not a finding about admissibility.
 */
export function passportExpiry(expiresOn: string, today: string, withinDays = PASSPORT_EXPIRY_WARNING_DAYS): PassportExpiry {
  const expiry = parseIsoDay(expiresOn);
  const start = parseIsoDay(today);
  if (expiry == null || start == null) return null;
  const days = Math.round((expiry - start) / 86_400_000);
  if (days < 0) return "expired";
  if (days <= withinDays) return "soon";
  return null;
}
