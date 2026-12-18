// Display helpers. Pure functions, no DOM.
import type { QuotaSnapshot } from "../api/endpoints";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Microdollars (millionths of a dollar) as dollars, e.g. 3_420_000 → "$3.42". */
export function dollars(microdollars: number): string {
  const value = Number.isFinite(microdollars) ? Math.max(0, microdollars) : 0;
  return usd.format(Math.floor(value / 10_000) / 100);
}

const DAY = 86_400;

/** "$3.42 of $10.00 left this month" (or "this week", "today", "in this period"). */
export function formatQuota(quota: Pick<QuotaSnapshot, "limit" | "estimated_remaining" | "window_seconds">): string {
  const window = quota.window_seconds;
  const period = window >= 27 * DAY && window <= 32 * DAY ? "this month" : window >= 6 * DAY && window <= 8 * DAY ? "this week" : window === DAY ? "today" : "in this period";
  return `${dollars(quota.estimated_remaining)} of ${dollars(quota.limit)} left ${period}`;
}

/** The allowance in two words for the top bar, e.g. "$3.42 left"; the full sentence is its name. */
export function formatQuotaShort(quota: Pick<QuotaSnapshot, "estimated_remaining">): string {
  return `${dollars(quota.estimated_remaining)} left`;
}

const dateFormat = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "long", day: "numeric" });

export function formatDate(ms: number): string {
  return dateFormat.format(new Date(ms));
}

/** True when the notebook is within `warnDays` of its deletion date. */
export function nearDeletion(deleteAfter: number, warnDays: number, now = Date.now()): boolean {
  return deleteAfter - now <= warnDays * DAY * 1000;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
