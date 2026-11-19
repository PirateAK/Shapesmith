import { describe, expect, it } from 'vitest'
import {
  MM_PER_IN,
  formatField,
  formatLength,
  formatLengthWithUnit,
  fromDisplay,
  gridStepMm,
  inchFraction,
  parseField,
  toDisplay,
} from './units'

describe('unit conversion', () => {
  it('treats an inch as 25.4 mm, both ways', () => {
    expect(fromDisplay(1, 'in')).toBeCloseTo(25.4, 9)
    expect(toDisplay(25.4, 'in')).toBeCloseTo(1, 12)
    expect(fromDisplay(3.5, 'in')).toBeCloseTo(88.9, 9)
    expect(toDisplay(200, 'mm')).toBe(200)
    expect(fromDisplay(200, 'mm')).toBe(200)
  })

  it('reads a typed field in the selected unit and survives the round trip', () => {
    expect(parseField('4', 'in')).toBeCloseTo(101.6, 9)
    expect(parseField('', 'in')).toBe(0)
    expect(parseField('nonsense', 'mm')).toBe(0)
    for (const mm of [0, 12.7, 88.9, 609.6, 1219.2]) {
      expect(parseField(formatField(mm, 'in'), 'in')).toBeCloseTo(mm, 2)
    }
  })
})

describe('display formatting', () => {
  it('prints sixteenths in inches, as a tape measure reads', () => {
    expect(inchFraction(56)).toBe('3 1/2')
    expect(inchFraction(4)).toBe('1/4')
    expect(inchFraction(16)).toBe('1')
    expect(inchFraction(0)).toBe('0')
    expect(inchFraction(-56)).toBe('-3 1/2')
    expect(inchFraction(19)).toBe('1 3/16')
  })

  it('shows fractions only when the length is one, otherwise thousandths', () => {
    expect(formatLength(88.9, 'in')).toBe('3 1/2')
    expect(formatLength(25.4, 'in')).toBe('1')
    expect(formatLength(25.4 * 0.375, 'in')).toBe('3/8')
    // 12.5 mm is 0.4921 in, not a sixteenth.
    expect(formatLength(12.5, 'in')).toBe('0.492')
    expect(formatLength(88.9, 'mm')).toBe('88.9')
    expect(formatLength(100, 'mm')).toBe('100')
  })

  it('appends the unit for readouts', () => {
    expect(formatLengthWithUnit(88.9, 'in')).toBe('3 1/2 in')
    expect(formatLengthWithUnit(88.9, 'mm')).toBe('88.9 mm')
  })

  it('writes a field without a unit or a fraction', () => {
    expect(formatField(88.9, 'in')).toBe('3.5')
    expect(formatField(88.9, 'mm')).toBe('88.9')
    expect(formatField(100, 'mm')).toBe('100')
  })
})

describe('grid steps', () => {
  const isInchFraction = (mm: number): boolean => {
    const thirtySeconds = (mm / MM_PER_IN) * 32
    return Math.abs(thirtySeconds - Math.round(thirtySeconds)) < 1e-9
  }

  it('uses round millimetres in mm mode', () => {
    expect(gridStepMm(4, 'mm')).toBe(5)
    expect(gridStepMm(0.5, 'mm')).toBe(20)
    expect(gridStepMm(200, 'mm')).toBe(1)
  })

  it('snaps the grid to inch fractions in inch mode', () => {
    for (const zoom of [0.2, 1, 4, 12, 50, 300]) {
      const step = gridStepMm(zoom, 'in')
      expect(isInchFraction(step)).toBe(true)
      // Readable, and the finest that stays readable.
      expect(step * zoom).toBeGreaterThanOrEqual(9)
    }
    expect(gridStepMm(4, 'in')).toBeCloseTo((1 / 8) * MM_PER_IN, 9)
  })
})
