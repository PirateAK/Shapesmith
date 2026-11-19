import { circleRecipe, buildRecipe } from './doc'
import { cutDocument, type CutResult } from './offset'
import type { Doc, KerfSettings, ReliefMode } from './types'

/**
 * Corner relief for inside corners.
 *
 * A round bit cannot cut a square inside corner: it leaves a radius of the bit's
 * own size in the material, so a rebate, a slot or a part that seats into another
 * will not assemble however accurate the drawing is. The fix on the machine is to
 * overcut the corner — plunge a circle of the bit's diameter there, so the
 * material that was in the way is gone.
 *
 * The corners are already known: the compensation builds a miter exactly where
 * the cutter turns into the material, and those miters are the places a radius is
 * left behind. Gentle joins are skipped, since a couple of degrees between two
 * segments of a traced curve is not a corner.
 */

export interface ReliefHole {
  x: number
  y: number
  radius: number
  /** How sharply the corner turns there, in radians. */
  turn: number
}

/** Below this, a join is a gentle bend rather than a corner worth relieving. */
export const RELIEF_MIN_TURN = (15 * Math.PI) / 180

export function reliefHoles(cut: CutResult, mode: ReliefMode, radius: number): ReliefHole[] {
  if (mode === 'off' || radius <= 0) return []

  const holes: ReliefHole[] = []
  const add = (x: number, y: number, turn: number): void => {
    // Two contours can meet at one corner; one hole clears it either way.
    if (holes.some((hole) => Math.hypot(hole.x - x, hole.y - y) < 1e-6)) return
    holes.push({ x, y, radius, turn })
  }

  for (const contour of cut.contours) {
    for (const corner of contour.relief) {
      if (corner.turn < RELIEF_MIN_TURN) continue

      if (mode === 'tbone') {
        // A T-bone is the same hole shifted along one edge, so the relief runs
        // with the cut and a mating part can slide in from that side.
        const length = Math.hypot(corner.dir.x, corner.dir.y) || 1
        add(
          corner.point.x + (radius * corner.dir.x) / length,
          corner.point.y + (radius * corner.dir.y) / length,
          corner.turn,
        )
      } else {
        add(corner.point.x, corner.point.y, corner.turn)
      }
    }
  }

  return holes
}

/**
 * The cut document with corner relief cut into it.
 *
 * `options.relief: false` leaves the holes out, which is what the crossing check
 * wants: a relief hole is deliberately tangent to the path it clears, so it is
 * not a collision and must not be reported as one.
 */
export function cutWithRelief(
  doc: Doc,
  kerf: KerfSettings,
  options: { relief?: boolean } = {},
): { doc: Doc; result: CutResult } | null {
  const cut = cutDocument(doc, kerf)
  if (!cut) return null

  const mode = kerf.relief ?? 'off'
  if (options.relief === false || mode === 'off') return cut

  const holes = reliefHoles(cut.result, mode, Math.abs(kerf.diameter) / 2)
  if (holes.length === 0) return cut

  for (const hole of holes) {
    buildRecipe(cut.doc, circleRecipe(hole.x, hole.y, hole.radius), 0.01)
  }

  cut.result.relief = holes
  return cut
}
