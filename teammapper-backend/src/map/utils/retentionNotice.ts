/**
 * When the nightly cleanup deletes a map that nobody uses after `created`: at
 * the first midnight UTC past its retention period. An invalid Date when
 * `days` gives none.
 */
export const cleanupDate = (created: Date, days: number): Date =>
  new Date(
    Date.UTC(
      created.getUTCFullYear(),
      created.getUTCMonth(),
      created.getUTCDate() + days + 1
    )
  )

/** Tells the operator at startup when the server deletes unused maps. */
export const retentionNotice = (now: Date, days: number): string => {
  const deleted = cleanupDate(now, days)
  if (isNaN(deleted.getTime())) {
    return 'DELETE_AFTER_DAYS is no valid number of days, so the deletion of unused maps will fail.'
  }
  return (
    `Unused maps are deleted after ${days} days (DELETE_AFTER_DAYS). ` +
    `Current time: ${now.toISOString()}. ` +
    `Example: a map created now and not used again would be deleted at ${deleted.toISOString()}.`
  )
}
