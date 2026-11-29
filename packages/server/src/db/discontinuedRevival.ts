/**
 * Whether an incoming notification row puts a brought-back item back on the
 * discontinued list. Olliix repeats each item for about a week with the same
 * discontinued date, so only a strictly NEWER date (Olliix discontinued it
 * again after it was brought back) counts. Dates are ISO YYYY-MM-DD, so string
 * comparison is date order.
 */
export function relistsRevivedItem(
  existing: { revivedAt: string | null; revivedDiscontinuedDate: string | null } | undefined,
  incomingDiscontinuedDate: string | null,
): boolean {
  if (!existing || existing.revivedAt === null || incomingDiscontinuedDate === null) return false;
  return existing.revivedDiscontinuedDate === null || incomingDiscontinuedDate > existing.revivedDiscontinuedDate;
}
