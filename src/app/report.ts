/**
 * The problem report, as a pre-filled email.
 *
 * There is no server behind this app and no issue tracker, so the honest way to
 * report something is a mail draft: it works offline, it needs no account, and the
 * person sending it can see exactly what is being sent before it goes. One address,
 * changeable in one place.
 */

/** Where a problem report goes. */
export const REPORT_EMAIL = 'leaderteamk@gmail.com'

/** `Shapesmith v0.1.0 — problem report` */
export function reportSubject(version: string): string {
  return `Shapesmith ${version} — problem report`
}

/**
 * The body: a prompt for the person to write in, then the build details.
 *
 * The prompt is first because that is the part only they can supply; the details
 * are under a rule so nothing has to be cleaned out when the text is trimmed.
 */
export function reportBody(details: string): string {
  return [
    'What happened:',
    '(describe it here — what you did, what you expected, and what happened instead)',
    '',
    '',
    '--- build details ---',
    details,
    '',
  ].join('\n')
}

/**
 * A `mailto:` URL carrying the subject and body.
 *
 * Line breaks are sent as CRLF, which is what a mail message wants and what older
 * clients need before they render the body as separate lines rather than one
 * paragraph.
 */
export function reportMailto(details: string, version: string): string {
  const subject = encodeURIComponent(reportSubject(version))
  const body = encodeURIComponent(reportBody(details).replace(/\r?\n/g, '\r\n'))
  return `mailto:${REPORT_EMAIL}?subject=${subject}&body=${body}`
}
