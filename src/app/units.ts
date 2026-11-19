/**
 * Display units.
 *
 * The document, the geometry model and every export are in millimetres — one
 * internal unit keeps the maths simple. This module is the boundary: it converts
 * what the user types in and what the interface shows them, and it chooses the
 * grid step so a grid snap lands on round inches when inches are selected.
 */

export type Unit = 'mm' | 'in'

export const MM_PER_IN = 25.4

/** Millimetres as the user's unit. */
export function toDisplay(mm: number, unit: Unit): number {
  return unit === 'in' ? mm / MM_PER_IN : mm
}

/** A number the user typed, in their unit, as millimetres. */
export function fromDisplay(value: number, unit: Unit): number {
  return unit === 'in' ? value * MM_PER_IN : value
}

/* ------------------------------------------------------------------ *
 * Formatting
 * ------------------------------------------------------------------ */

const trim = (n: number, dp: number): string => {
  if (!Number.isFinite(n)) return '0'
  const fixed = n.toFixed(dp)
  return fixed.includes('.') ? fixed.replace(/\.?0+$/, '') : fixed
}

/** Reduce `count`/`denom` and render it as a proper fraction. */
export function inchFraction(ticks: number, denom = 16): string {
  if (!Number.isFinite(ticks)) return '0'
  const sign = ticks < 0 ? '-' : ''
  const abs = Math.abs(ticks)
  const whole = Math.floor(abs / denom)
  let rem = Math.round(abs - whole * denom)
  let bottom = denom
  while (rem > 0 && rem % 2 === 0 && bottom % 2 === 0) {
    rem /= 2
    bottom /= 2
  }
  if (rem === 0) return `${sign}${whole}`
  if (whole === 0) return `${sign}${rem}/${bottom}`
  return `${sign}${whole} ${rem}/${bottom}`
}

/**
 * A length as it should read on screen.
 *
 * In inches it shows sixteenths when the value is one — which is what a tape
 * measure shows, and what a woodworker reads at a glance — and falls back to
 * thousandths when it is not.
 */
export function formatLength(mm: number, unit: Unit): string {
  if (unit === 'mm') return trim(mm, 2)
  const inches = mm / MM_PER_IN
  const ticks = inches * 16
  if (Math.abs(ticks - Math.round(ticks)) < 0.02) return inchFraction(Math.round(ticks))
  return trim(inches, 3)
}

/** A length with its unit appended, e.g. `88.9 mm` or `3 1/2 in`. */
export function formatLengthWithUnit(mm: number, unit: Unit): string {
  return `${formatLength(mm, unit)} ${unit}`
}

/** A number for an `<input>`: no unit suffix, no fraction. */
export function formatField(mm: number, unit: Unit): string {
  if (unit === 'in') return trim(mm / MM_PER_IN, 4)
  return Number.isInteger(mm) ? String(mm) : trim(mm, 2)
}

/** Parse what an `<input>` holds. Blank or nonsense reads as zero. */
export function parseField(text: string, unit: Unit): number {
  const value = Number(text)
  if (!Number.isFinite(value)) return 0
  return fromDisplay(value, unit)
}

/* ------------------------------------------------------------------ *
 * Grid
 * ------------------------------------------------------------------ */

const MM_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000]

/** Fractions of an inch down to 1/32, then whole and larger steps. */
const INCH_STEPS = [
  1 / 32,
  1 / 16,
  1 / 8,
  1 / 4,
  1 / 2,
  1,
  2,
  6,
  12,
  24,
  60,
  120,
]

/**
 * Spacing of the minor grid in millimetres, fine enough to be useful but never
 * closer than about nine screen pixels. In inch mode the candidates are inch
 * fractions, so snapping lands on a value you can read off a rule.
 */
export function gridStepMm(zoom: number, unit: Unit = 'mm'): number {
  if (unit === 'in') {
    for (const inches of INCH_STEPS) {
      const mm = inches * MM_PER_IN
      if (mm * zoom >= 9) return mm
    }
    return INCH_STEPS[INCH_STEPS.length - 1] * MM_PER_IN
  }
  for (const mm of MM_STEPS) if (mm * zoom >= 9) return mm
  return MM_STEPS[MM_STEPS.length - 1]
}
