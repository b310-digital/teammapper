import { retentionNotice } from './retentionNotice'

describe('retentionNotice', () => {
  const now = new Date('2026-01-15T13:45:00.000Z')

  it('names the setting, the current time and an example deletion', () => {
    expect(retentionNotice(now, 30)).toBe(
      'Unused maps are deleted after 30 days (DELETE_AFTER_DAYS). ' +
        'Current time: 2026-01-15T13:45:00.000Z. ' +
        'Example: a map created now and not used again would be deleted at 2026-02-15T00:00:00.000Z.'
    )
  })

  it('reports a setting that is no number instead of throwing', () => {
    expect(retentionNotice(now, NaN)).toContain('no valid number of days')
  })
})
