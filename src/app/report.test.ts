import { describe, expect, it } from 'vitest'
import { REPORT_EMAIL, reportBody, reportMailto, reportSubject } from './report'

const details = [
  'Shapesmith',
  'version: v0.1.0',
  'built: 30 Oct 2026',
  'browser: Mozilla/5.0',
  'platform: Win32',
  'screen: 1920 × 1080 @ 1×',
  'units: mm',
  'drawing: 12 nodes · 9 edges',
].join('\n')

describe('problem report', () => {
  it('addresses the report, with the version in the subject', () => {
    expect(reportSubject('v0.1.0')).toBe('Shapesmith v0.1.0 — problem report')

    const url = reportMailto(details, 'v0.1.0')
    expect(url.startsWith(`mailto:${REPORT_EMAIL}?`)).toBe(true)
    expect(url).toContain(`subject=${encodeURIComponent('Shapesmith v0.1.0 — problem report')}`)
  })

  it('asks what happened before the build details', () => {
    const body = reportBody(details)
    expect(body.startsWith('What happened:')).toBe(true)
    expect(body).toContain('--- build details ---')
    expect(body.indexOf('What happened:')).toBeLessThan(body.indexOf('Shapesmith'))
    // The details go in untouched, so nothing has to be tidied out of the draft.
    expect(body).toContain(details)
  })

  it('sends line breaks as CRLF, which mail clients expect', () => {
    const url = reportMailto(details, 'v0.1.0')
    const body = decodeURIComponent(url.slice(url.indexOf('body=') + 5))
    expect(body).toContain('\r\n')
    expect(body).not.toMatch(/[^\r]\n/)
    expect(body).toContain('drawing: 12 nodes · 9 edges')
  })

  it('encodes what would otherwise break the URL', () => {
    const url = reportMailto('drawing: 12 nodes · 9 edges & more', 'v0.1.0')
    // A raw space, ampersand or newline would end the body early or split a field.
    expect(url).not.toMatch(/[ \n]/)
    const body = decodeURIComponent(url.slice(url.indexOf('body=') + 5))
    expect(body).toContain('12 nodes · 9 edges & more')
  })

  it('round-trips the whole body through the URL', () => {
    const url = reportMailto(details, 'v0.1.0')
    const body = decodeURIComponent(url.slice(url.indexOf('body=') + 5))
    expect(body.replace(/\r\n/g, '\n')).toBe(reportBody(details))
  })
})
