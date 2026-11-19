import { describe, expect, it } from 'vitest'
import { detailsReport, type ReportInput } from './about'

const base: ReportInput = {
  stamp: 'v0.1.0 · 30 Oct 2026',
  browser: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
  platform: 'Win32',
  screen: '1680 × 1050 @ 1×',
  units: 'mm',
  nodes: 12,
  edges: 9,
}

const lines = (text: string): string[] => text.split('\n')

describe('build report', () => {
  it('splits the stamp into a version and a build date', () => {
    const report = detailsReport(base)
    expect(lines(report)).toContain('version: v0.1.0')
    expect(lines(report)).toContain('built: 30 Oct 2026')
  })

  it('carries the browser, the machine and the drawing, one field per line', () => {
    const report = detailsReport(base)
    expect(lines(report)).toEqual([
      'Shapesmith',
      'version: v0.1.0',
      'built: 30 Oct 2026',
      `browser: ${base.browser}`,
      'platform: Win32',
      'screen: 1680 × 1050 @ 1×',
      'units: mm',
      'drawing: 12 nodes · 9 edges',
    ])
  })

  it('does not invent a date for a build with no stamp', () => {
    const report = detailsReport({ ...base, stamp: 'dev build' })
    expect(lines(report)).toContain('version: dev build')
    expect(lines(report)).toContain('built: unknown')
  })

  it('keeps the version when the date half is missing', () => {
    const [version, built] = detailsReport({ ...base, stamp: '0.2.0' })
      .split('\n')
      .filter((line) => line.startsWith('version:') || line.startsWith('built:'))
      .map((line) => line.replace(/^\w+: /, ''))
    expect([version, built]).toEqual(['0.2.0', 'unknown'])
  })

  it('reports an empty drawing as zero rather than blank', () => {
    const report = detailsReport({ ...base, nodes: 0, edges: 0 })
    expect(lines(report)).toContain('drawing: 0 nodes · 0 edges')
  })
})
