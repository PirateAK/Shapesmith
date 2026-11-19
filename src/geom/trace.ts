import { arcInfo, bulgeFrom3Points, dist, mod2pi } from './arc'
import type { Vec } from './types'

/**
 * Automatic tracing of a reference image into editable geometry.
 *
 * Two ways of reading a picture:
 *  - `outline` treats the ink as a solid region and follows its boundary. Good
 *    for a photo or silhouette of the actual part.
 *  - `centre` thins the ink to a one-pixel skeleton and follows the middle of
 *    the strokes. Good for a hand-drawn outline, which would otherwise come out
 *    as two parallel loops (the outside and inside of the drawn line).
 *
 * Contours come out as pixel-space points, are simplified, then fitted to the
 * line/arc primitives the document model uses, so the result is editable rather
 * than a thousand-segment blob. Fitting validates against the *dense* contour,
 * so two straight edges that happen to share a circle cannot be mistaken for an
 * arc through the corner between them.
 */

export type TraceMode = 'outline' | 'centre'

export interface TracedRecipe {
  points: Vec[]
  edges: { a: number; b: number; bulge: number }[]
}

export interface TracedPath {
  points: Vec[]
  closed: boolean
}

/* ------------------------------------------------------------------ *
 * Thresholding
 * ------------------------------------------------------------------ */

export function luminance(data: Uint8ClampedArray, pixelCount: number): Uint8Array {
  const out = new Uint8Array(pixelCount)
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4
    out[i] = (data[o] * 299 + data[o + 1] * 587 + data[o + 2] * 114) / 1000
  }
  return out
}

/** Otsu's method: the threshold that best splits the histogram in two. */
export function otsu(lum: Uint8Array): number {
  const hist = new Array<number>(256).fill(0)
  for (let i = 0; i < lum.length; i++) hist[lum[i]]++

  const total = lum.length
  let weightedSum = 0
  for (let t = 0; t < 256; t++) weightedSum += t * hist[t]

  let sumB = 0
  let weightB = 0
  let best = 127
  let bestVariance = -1

  for (let t = 0; t < 256; t++) {
    weightB += hist[t]
    if (weightB === 0) continue
    const weightF = total - weightB
    if (weightF === 0) break
    sumB += t * hist[t]
    const meanB = sumB / weightB
    const meanF = (weightedSum - sumB) / weightF
    const between = weightB * weightF * (meanB - meanF) * (meanB - meanF)
    if (between > bestVariance) {
      bestVariance = between
      best = t
    }
  }
  return best
}

/**
 * Binary ink mask. Polarity is decided automatically: whichever class dominates
 * the picture's border is treated as background, so both dark ink on paper and
 * a light object on a dark table work. `invert` flips that decision.
 */
export function buildMask(
  lum: Uint8Array,
  w: number,
  h: number,
  threshold: number,
  invert: boolean,
): Uint8Array {
  let darkBorder = 0
  let lightBorder = 0
  const look = (x: number, y: number): void => {
    if (lum[y * w + x] <= threshold) darkBorder++
    else lightBorder++
  }
  for (let x = 0; x < w; x++) {
    look(x, 0)
    look(x, h - 1)
  }
  for (let y = 0; y < h; y++) {
    look(0, y)
    look(w - 1, y)
  }

  const autoInkIsDark = !(darkBorder > lightBorder)
  const inkIsDark = invert ? !autoInkIsDark : autoInkIsDark

  const mask = new Uint8Array(w * h)
  for (let i = 0; i < lum.length; i++) {
    const dark = lum[i] <= threshold
    mask[i] = inkIsDark ? (dark ? 1 : 0) : dark ? 0 : 1
  }
  return mask
}

/* ------------------------------------------------------------------ *
 * Contour extraction (marching squares)
 * ------------------------------------------------------------------ */

/**
 * Closed boundaries of the ink regions. Points live in pixel-centre space, so a
 * filled pixel at (0,0) is the square (-0.5,-0.5)–(0.5,0.5).
 */
export function traceOutlines(mask: Uint8Array, w: number, h: number, minArea = 0): Vec[][] {
  const W = w + 2
  const H = h + 2
  const at = (i: number, j: number): number => {
    const x = i - 1
    const y = j - 1
    if (x < 0 || y < 0 || x >= w || y >= h) return 0
    return mask[y * w + x]
  }

  const segs: Array<[Vec, Vec]> = []

  for (let j = 0; j < H - 1; j++) {
    for (let i = 0; i < W - 1; i++) {
      const a = at(i, j)
      const b = at(i + 1, j)
      const c = at(i + 1, j + 1)
      const d = at(i, j + 1)
      const index = a * 8 + b * 4 + c * 2 + d
      if (index === 0 || index === 15) continue

      const T: Vec = { x: i + 0.5, y: j }
      const R: Vec = { x: i + 1, y: j + 0.5 }
      const B: Vec = { x: i + 0.5, y: j + 1 }
      const L: Vec = { x: i, y: j + 0.5 }

      switch (index) {
        case 1:
        case 14:
          segs.push([L, B])
          break
        case 2:
        case 13:
          segs.push([B, R])
          break
        case 3:
        case 12:
          segs.push([L, R])
          break
        case 4:
        case 11:
          segs.push([T, R])
          break
        case 6:
        case 9:
          segs.push([T, B])
          break
        case 7:
        case 8:
          segs.push([T, L])
          break
        case 5:
        case 10: {
          // Saddle: the cell average decides whether the middle counts as ink.
          const centre = (a + b + c + d) / 4 >= 0.5
          if (index === 5) {
            if (centre) segs.push([T, L], [B, R])
            else segs.push([T, R], [L, B])
          } else if (centre) {
            segs.push([T, R], [L, B])
          } else {
            segs.push([T, L], [B, R])
          }
          break
        }
        default:
          break
      }
    }
  }

  const key = (p: Vec): string => `${p.x.toFixed(2)},${p.y.toFixed(2)}`
  const buckets = new Map<string, number[]>()
  segs.forEach((seg, index) => {
    for (const p of seg) {
      const k = key(p)
      const list = buckets.get(k)
      if (list) list.push(index)
      else buckets.set(k, [index])
    }
  })

  const used = new Uint8Array(segs.length)
  const loops: Vec[][] = []

  for (let s = 0; s < segs.length; s++) {
    if (used[s]) continue
    used[s] = 1
    const start = segs[s][0]
    const loop: Vec[] = [start, segs[s][1]]
    let current = segs[s][1]

    for (;;) {
      const k = key(current)
      const candidates = buckets.get(k) ?? []
      const nextIndex = candidates.find((index) => !used[index])
      if (nextIndex === undefined) break
      used[nextIndex] = 1
      const seg = segs[nextIndex]
      const next = key(seg[0]) === k ? seg[1] : seg[0]
      current = next
      if (key(next) === key(start)) break
      loop.push(next)
    }

    if (loop.length >= 3) {
      // Padding offset: padded sample i maps to original sample i - 1.
      const shifted = loop.map((p) => ({ x: p.x - 1, y: p.y - 1 }))
      if (Math.abs(polygonArea(shifted)) >= minArea) loops.push(shifted)
    }
  }

  return loops
}

function polygonArea(points: Vec[]): number {
  let area = 0
  for (let i = 0; i < points.length; i++) {
    const a = points[i]
    const b = points[(i + 1) % points.length]
    area += a.x * b.y - b.x * a.y
  }
  return area / 2
}

/* ------------------------------------------------------------------ *
 * Skeleton extraction (Zhang-Suen thinning)
 * ------------------------------------------------------------------ */

/**
 * 3×3 majority filter. A photographed or JPEG-compressed edge is jagged, and
 * every jag becomes a thorn when the mask is thinned.
 */
export function smoothMask(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let count = 0
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          if (nx < 0 || nx >= w) continue
          count += mask[ny * w + nx]
        }
      }
      out[y * w + x] = count >= 5 ? 1 : 0
    }
  }
  return out
}

/** Thin the mask to a one-pixel skeleton so drawn lines trace as single paths. */
export function thin(mask: Uint8Array, w: number, h: number): Uint8Array {
  const grid = Uint8Array.from(mask)
  const at = (x: number, y: number): number =>
    x < 0 || y < 0 || x >= w || y >= h ? 0 : grid[y * w + x]

  let changed = true
  let guard = 0
  while (changed && guard++ < 200) {
    changed = false
    for (const step of [0, 1]) {
      const remove: number[] = []
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          if (!grid[y * w + x]) continue
          const p2 = at(x, y - 1)
          const p3 = at(x + 1, y - 1)
          const p4 = at(x + 1, y)
          const p5 = at(x + 1, y + 1)
          const p6 = at(x, y + 1)
          const p7 = at(x - 1, y + 1)
          const p8 = at(x - 1, y)
          const p9 = at(x - 1, y - 1)

          const count = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9
          if (count < 2 || count > 6) continue

          const seq = [p2, p3, p4, p5, p6, p7, p8, p9, p2]
          let transitions = 0
          for (let i = 0; i < 8; i++) if (seq[i] === 0 && seq[i + 1] === 1) transitions++
          if (transitions !== 1) continue

          if (step === 0) {
            if (p2 * p4 * p6 !== 0) continue
            if (p4 * p6 * p8 !== 0) continue
          } else {
            if (p2 * p4 * p8 !== 0) continue
            if (p2 * p6 * p8 !== 0) continue
          }

          remove.push(y * w + x)
        }
      }
      if (remove.length > 0) {
        changed = true
        for (const index of remove) grid[index] = 0
      }
    }
  }
  return grid
}

/**
 * Cut off short dead-end branches (spurs) left by thinning a rough edge.
 * Any branch that reaches a junction within `maxLength` pixels is debris.
 */
export function pruneSpurs(skel: Uint8Array, w: number, h: number, maxLength = 8): Uint8Array {
  const grid = Uint8Array.from(skel)
  const at = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < w && y < h && grid[y * w + x] === 1
  const neighbours = (x: number, y: number): Array<[number, number]> => {
    const out: Array<[number, number]> = []
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if ((dx || dy) && at(x + dx, y + dy)) out.push([x + dx, y + dy])
      }
    }
    return out
  }

  for (let pass = 0; pass < 3; pass++) {
    let removed = 0
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!at(x, y)) continue
        const startNeighbours = neighbours(x, y)
        if (startNeighbours.length !== 1) continue

        const trail: Array<[number, number]> = [[x, y]]
        let prev: [number, number] = [x, y]
        let current = startNeighbours[0]
        let reachedJunction = false

        for (let step = 0; step < maxLength; step++) {
          const options = neighbours(current[0], current[1]).filter(
            (n) => !(n[0] === prev[0] && n[1] === prev[1]),
          )
          if (options.length > 1) {
            reachedJunction = true
            break
          }
          if (options.length === 0) break
          trail.push(current)
          prev = current
          current = options[0]
        }

        if (reachedJunction) {
          for (const [tx, ty] of trail) grid[ty * w + tx] = 0
          removed++
        }
      }
    }
    if (removed === 0) break
  }

  return grid
}

/**
 * Remove the 2×2 blocks thinning leaves behind.
 *
 * A filled 2×2 square makes all four pixels look like junctions (degree 3 or 4),
 * which then shreds a clean stroke into fragments when walked. Deleting one -
 * the highest-degree one - corner of each block leaves an L that is still
 * 8-connected, so the stroke survives and the fake junctions disappear.
 */
export function cleanSkeleton(skel: Uint8Array, w: number, h: number): Uint8Array {
  const grid = Uint8Array.from(skel)
  const on = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < w && y < h && grid[y * w + x] === 1
  const degree = (x: number, y: number): number => {
    let d = 0
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if ((dx || dy) && on(x + dx, y + dy)) d++
      }
    }
    return d
  }

  let changed = true
  let guard = 0
  while (changed && guard++ < 20) {
    changed = false
    for (let y = 0; y < h - 1; y++) {
      for (let x = 0; x < w - 1; x++) {
        if (!(on(x, y) && on(x + 1, y) && on(x, y + 1) && on(x + 1, y + 1))) continue
        let best: [number, number] | null = null
        let bestDegree = 2
        for (const [cx, cy] of [
          [x, y],
          [x + 1, y],
          [x, y + 1],
          [x + 1, y + 1],
        ]) {
          const d = degree(cx, cy)
          if (d > bestDegree) {
            bestDegree = d
            best = [cx, cy]
          }
        }
        if (best) {
          grid[best[1] * w + best[0]] = 0
          changed = true
        }
      }
    }
  }
  return grid
}

/** Split a skeleton into open strokes ending at endpoints and junctions. */
export function traceSkeleton(skel: Uint8Array, w: number, h: number): TracedPath[] {
  const on = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < w && y < h && skel[y * w + x] === 1
  const idx = (x: number, y: number): number => y * w + x

  const neighbours = (x: number, y: number): Vec[] => {
    const out: Vec[] = []
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue
        if (on(x + dx, y + dy)) out.push({ x: x + dx, y: y + dy })
      }
    }
    return out
  }

  const degree = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (on(x, y)) degree[idx(x, y)] = neighbours(x, y).length
    }
  }

  const isNode = (p: Vec): boolean => degree[idx(p.x, p.y)] !== 2
  const edgeKey = (a: Vec, b: Vec): string => {
    const ia = idx(a.x, a.y)
    const ib = idx(b.x, b.y)
    return ia < ib ? `${ia}-${ib}` : `${ib}-${ia}`
  }

  const used = new Set<string>()
  const paths: TracedPath[] = []

  /**
   * Follow the stroke, always taking the straightest unused step. Staircase
   * artefacts make most degree-3 pixels fake junctions, so stopping at every one
   * shreds a smooth outline into hundreds of fragments; continuing straight
   * through them keeps the stroke whole and meets real branches head-on.
   */
  const walk = (start: Vec, first: Vec): Vec[] => {
    const points: Vec[] = [start, first]
    used.add(edgeKey(start, first))
    let prev = start
    let current = first
    for (;;) {
      const options = neighbours(current.x, current.y).filter(
        (n) => !(n.x === prev.x && n.y === prev.y) && !used.has(edgeKey(current, n)),
      )
      if (options.length === 0) break

      let best = options[0]
      let bestScore = -Infinity
      const dx = current.x - prev.x
      const dy = current.y - prev.y
      for (const option of options) {
        const ox = option.x - current.x
        const oy = option.y - current.y
        const score = (dx * ox + dy * oy) / (Math.hypot(ox, oy) || 1)
        if (score > bestScore) {
          bestScore = score
          best = option
        }
      }

      used.add(edgeKey(current, best))
      prev = current
      current = best
      points.push(current)
      if (current.x === start.x && current.y === start.y) break
    }
    return points
  }

  /**
   * A walk that comes back to within a pixel of where it started has closed a
   * loop. It has to be judged here rather than by a walk-order flag: diagonal
   * steps make most pixels on a circle degree-3, so a ring often starts on a
   * fake junction and cannot take the final step back onto its own first edge.
   */
  const finish = (points: Vec[], start: Vec): void => {
    const last = points[points.length - 1]
    const meets = Math.abs(last.x - start.x) <= 1 && Math.abs(last.y - start.y) <= 1
    if (meets && points.length >= 8) {
      const trimmed = last.x === start.x && last.y === start.y ? points.slice(0, -1) : points
      paths.push({ points: trimmed, closed: true })
    } else if (points.length >= 2) {
      paths.push({ points, closed: false })
    }
  }

  // Strokes that start at an endpoint or a junction.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!on(x, y) || !isNode({ x, y })) continue
      for (const nbr of neighbours(x, y)) {
        if (used.has(edgeKey({ x, y }, nbr))) continue
        finish(walk({ x, y }, nbr), { x, y })
      }
    }
  }

  // Whatever is left forms closed loops with no endpoints at all.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!on(x, y)) continue
      const nbr = neighbours(x, y).find((n) => !used.has(edgeKey({ x, y }, n)))
      if (!nbr) continue
      const points = walk({ x, y }, nbr)
      if (points.length >= 3) paths.push({ points, closed: true })
    }
  }

  // Walking through junctions leaves short fragments that merely re-trace ground
  // a longer stroke already covers. Keep the long strokes, drop the overlapping
  // leftovers.
  const occupancy = new Uint8Array(w * h)
  const accepted: TracedPath[] = []
  const mark = (x: number, y: number): void => {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx
        const ny = y + dy
        if (nx >= 0 && ny >= 0 && nx < w && ny < h) occupancy[ny * w + nx] = 1
      }
    }
  }

  for (const path of paths.sort((a, b) => b.points.length - a.points.length)) {
    let covered = 0
    for (const p of path.points) if (occupancy[p.y * w + p.x]) covered++
    // Neighbourhood coverage, not exact pixels: a locally 2-pixel-wide skeleton
    // creates a parallel twin of the stroke, which must not become a second
    // outline one pixel away from the first.
    if (path.points.length >= 3 && covered / path.points.length > 0.6) continue
    for (const p of path.points) mark(p.x, p.y)
    accepted.push(path)
  }

  return accepted
}

/* ------------------------------------------------------------------ *
 * Simplification (Ramer–Douglas–Peucker, keeping indices)
 * ------------------------------------------------------------------ */

function pointSegmentDistance(p: Vec, a: Vec, b: Vec): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  if (len2 < 1e-12) return dist(p, a)
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t))
}

function rdpKeep(points: Vec[], a: number, b: number, tolerance: number, keep: Set<number>): void {
  const stack: Array<[number, number]> = [[a, b]]
  while (stack.length > 0) {
    const [i, j] = stack.pop() as [number, number]
    if (j <= i + 1) continue
    let maxDistance = -1
    let maxIndex = -1
    for (let k = i + 1; k < j; k++) {
      const d = pointSegmentDistance(points[k], points[i], points[j])
      if (d > maxDistance) {
        maxDistance = d
        maxIndex = k
      }
    }
    if (maxDistance > tolerance && maxIndex > 0) {
      keep.add(maxIndex)
      stack.push([i, maxIndex], [maxIndex, j])
    }
  }
}

/** Indices of the points an open polyline keeps. */
export function openKeep(points: Vec[], tolerance: number): number[] {
  const n = points.length
  if (n <= 2) return points.map((_, i) => i)
  const keep = new Set<number>([0, n - 1])
  rdpKeep(points, 0, n - 1, tolerance, keep)
  return [...keep].sort((a, b) => a - b)
}

/**
 * For a closed loop: a copy of the points re-based to start at the widest span,
 * plus the indices of the vertices to keep, in loop order.
 */
export function closedKeep(points: Vec[], tolerance: number): { seq: Vec[]; keep: number[] } {
  const n = points.length
  if (n < 5) return { seq: points.slice(), keep: points.map((_, i) => i) }

  let p0 = 0
  for (let i = 1; i < n; i++) {
    if (dist(points[i], points[0]) > dist(points[p0], points[0])) p0 = i
  }
  const ext = [...points, ...points]
  let p1 = p0 + 1
  for (let k = p0 + 1; k <= p0 + n; k++) {
    if (dist(ext[k], ext[p0]) > dist(ext[p1], ext[p0])) p1 = k
  }

  const keepExt = new Set<number>([p0, p1])
  rdpKeep(ext, p0, p1, tolerance, keepExt)
  rdpKeep(ext, p1, p0 + n, tolerance, keepExt)

  const seq = [...points.slice(p0), ...points.slice(0, p0)]
  const keep = [...keepExt]
    .sort((a, b) => a - b)
    .map((e) => e - p0)
    .filter((e) => e >= 0 && e < n)

  return { seq, keep }
}

/**
 * Drop kept vertices that sit within tolerance of the line through their
 * neighbours. Marching squares chamfers pixel corners, which otherwise survives
 * simplification as pairs of near-duplicate vertices and gets fitted as a tiny
 * arc on every corner.
 */
export function pruneIndices(
  points: Vec[],
  keep: number[],
  closed: boolean,
  tolerance: number,
): number[] {
  const work = keep.slice()
  const minimum = closed ? 3 : 2
  if (work.length <= minimum) return work

  const deviation = (index: number): number => {
    const n = work.length
    const cur = points[work[index]]
    const prev = points[work[(index - 1 + n) % n]]
    const nxt = points[work[(index + 1) % n]]
    return pointSegmentDistance(cur, prev, nxt)
  }

  // Remove the flattest vertex each time: a whole-pass removal can wipe a loop
  // out entirely (every vertex of a pixel-chamfered square qualifies), which
  // then has to be thrown away and the outline stays faceted.
  for (;;) {
    if (work.length <= minimum) break
    let bestIndex = -1
    let bestDistance = tolerance
    for (let i = 0; i < work.length; i++) {
      if (!closed && (i === 0 || i === work.length - 1)) continue
      const d = deviation(i)
      if (d <= bestDistance) {
        bestDistance = d
        bestIndex = i
      }
    }
    if (bestIndex < 0) break
    work.splice(bestIndex, 1)
  }

  return work
}

export function simplifyOpen(points: Vec[], tolerance: number): Vec[] {
  return openKeep(points, tolerance).map((i) => points[i])
}

export function simplifyClosed(points: Vec[], tolerance: number): Vec[] {
  const { seq, keep } = closedKeep(points, tolerance)
  return keep.map((i) => seq[i])
}

/* ------------------------------------------------------------------ *
 * Primitive fitting
 * ------------------------------------------------------------------ */

/** Does the dense run i..j stay within `tol` of the straight chord, moving forward? */
export function lineFits(points: Vec[], i: number, j: number, tol: number): boolean {
  const a = points[i]
  const b = points[j]
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  if (len2 < 1e-9) return false

  let previousT = -Infinity
  for (let k = i + 1; k < j; k++) {
    const p = points[k]
    const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2
    if (t <= previousT + 1e-9) return false
    previousT = t
    if (pointSegmentDistance(p, a, b) > tol) return false
  }
  return true
}

export interface Circle {
  cx: number
  cy: number
  r: number
}

function determinant3(m: number[][]): number {
  return (
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
  )
}

function solve3(m: number[][], v: number[]): [number, number, number] | null {
  const det = determinant3(m)
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null
  const out: number[] = []
  for (let col = 0; col < 3; col++) {
    const copy = m.map((row) => row.slice())
    for (let row = 0; row < 3; row++) copy[row][col] = v[row]
    out.push(determinant3(copy) / det)
  }
  return [out[0], out[1], out[2]]
}

/**
 * Circle fit through a run of points.
 *
 * Fits x² + y² = 2a·x + 2b·y + c by least squares, so the centre is (a, b) and
 * r² = c + a² + b² — a form that is easy to verify rather than a page of
 * expanded determinants.
 */
export function circleFit(points: Vec[], i: number, j: number): Circle | null {
  let n = 0
  let sx = 0
  let sy = 0
  let sxx = 0
  let syy = 0
  let sxy = 0
  let sxz = 0
  let syz = 0
  let sz = 0

  for (let k = i; k <= j; k++) {
    const x = points[k].x
    const y = points[k].y
    const z = x * x + y * y
    n++
    sx += x
    sy += y
    sxx += x * x
    syy += y * y
    sxy += x * y
    sxz += x * z
    syz += y * z
    sz += z
  }
  if (n < 4) return null

  const solution = solve3(
    [
      [2 * sxx, 2 * sxy, sx],
      [2 * sxy, 2 * syy, sy],
      [2 * sx, 2 * sy, n],
    ],
    [sxz, syz, sz],
  )
  if (!solution) return null

  const [cx, cy, c] = solution
  const rSq = c + cx * cx + cy * cy
  if (!Number.isFinite(rSq) || rSq <= 0) return null
  const r = Math.sqrt(rSq)
  if (!Number.isFinite(r) || r < 1 || r > 1e7) return null
  return { cx, cy, r }
}

const wrapPi = (a: number): number => {
  let d = a
  while (d > Math.PI) d -= Math.PI * 2
  while (d <= -Math.PI) d += Math.PI * 2
  return d
}

/**
 * Bulge of the arc through the dense run i..j, or null if those points are not a
 * clean circular sweep within tolerance.
 *
 * The arc is anchored on the run's first, middle and last points rather than on a
 * best-fit circle: a bulge arc always passes through its own endpoints, so
 * validating against a circle that passes somewhere else would accept geometry
 * the emitted edge cannot represent.
 */
export function arcFit(points: Vec[], i: number, j: number, tol: number): number | null {
  if (j - i < 4) return null
  const start = points[i]
  const end = points[j]
  const chord = dist(start, end)
  if (chord < 1e-9) return null

  const bulge = bulgeFrom3Points(start, points[(i + j) >> 1], end)
  if (bulge === null) return null

  const info = arcInfo(start, end, bulge)
  if (!info) return null
  if (Math.abs(info.sweep) < 0.15) return null // too flat to be worth an arc
  if (Math.abs(info.sweep) > Math.PI * 2 - 1e-3) return null // would be a full circle

  const sign = info.sweep > 0 ? 1 : -1
  const limit = Math.abs(info.sweep) + 0.05
  for (let k = i; k <= j; k++) {
    const p = points[k]
    const d = Math.hypot(p.x - info.center.x, p.y - info.center.y)
    if (Math.abs(d - info.radius) > tol) return null
    const angle = Math.atan2(p.y - info.center.y, p.x - info.center.x)
    const progress = wrapPi(angle - info.startAngle) * sign
    if (progress < -0.05 || progress > limit) return null
  }

  // If the bow is within a couple of tolerances of the chord, a line is the
  // better primitive: this is what keeps pixel chamfers from becoming arcs.
  if ((Math.abs(bulge) * chord) / 2 <= tol * 2) return null

  return bulge
}

/**
 * A closed loop that is a circle all the way round.
 *
 * Worth catching before the run-by-run fit: a closed loop has no corner to break
 * it at, so the greedy fit stops short of a full turn and closes the gap with a
 * straight chord, leaving a bite out of a circle.
 */
export function fullCircleFit(
  points: Vec[],
  tolerance: number,
): { cx: number; cy: number; r: number; ccw: boolean } | null {
  const n = points.length
  if (n < 12) return null
  const circle = circleFit(points, 0, n - 1)
  if (!circle) return null

  for (const p of points) {
    const d = Math.hypot(p.x - circle.cx, p.y - circle.cy)
    if (Math.abs(d - circle.r) > tolerance) return null
  }

  // Direction of travel, so the traced winding survives into the arcs.
  let sweep = 0
  let previous = Math.atan2(points[0].y - circle.cy, points[0].x - circle.cx)
  for (let i = 1; i < n; i++) {
    const angle = Math.atan2(points[i].y - circle.cy, points[i].x - circle.cx)
    sweep += wrapPi(angle - previous)
    previous = angle
  }
  if (Math.abs(sweep) < Math.PI * 1.9) return null

  return { cx: circle.cx, cy: circle.cy, r: circle.r, ccw: sweep > 0 }
}

/**
 * Split arcs wider than half a turn into equal pieces on the same circle.
 *
 * The shape is identical either way, but a 336° bulge is a primitive that post
 * processors and CAM offsetting handle badly; two 168° arcs cut the same curve.
 */
export function splitWideArcs(
  points: Vec[],
  edges: { a: number; b: number; bulge: number }[],
): { points: Vec[]; edges: { a: number; b: number; bulge: number }[] } {
  const outPoints = points.slice()
  const outEdges: { a: number; b: number; bulge: number }[] = []

  for (const edge of edges) {
    const info = arcInfo(outPoints[edge.a], outPoints[edge.b], edge.bulge)
    if (!info || Math.abs(info.sweep) <= Math.PI + 1e-9) {
      outEdges.push(edge)
      continue
    }

    const parts = Math.ceil(Math.abs(info.sweep) / Math.PI)
    let from = edge.a
    for (let i = 1; i <= parts; i++) {
      let to: number
      if (i === parts) {
        to = edge.b
      } else {
        const angle = info.startAngle + (info.sweep * i) / parts
        to = outPoints.length
        outPoints.push({
          x: info.center.x + Math.cos(angle) * info.radius,
          y: info.center.y + Math.sin(angle) * info.radius,
        })
      }
      outEdges.push({ a: from, b: to, bulge: Math.tan(info.sweep / parts / 4) })
      from = to
    }
  }

  return { points: outPoints, edges: outEdges }
}

/**
 * Fit a traced path into line and arc primitives.
 *
 * The simplified vertices are only candidate breakpoints; every candidate run is
 * validated against the original dense contour, so a fit can never cut across a
 * corner the contour actually has.
 */
export function fitPath(path: TracedPath, tolerance: number, useArcs: boolean): TracedRecipe {
  if (path.points.length < 2) return { points: path.points.slice(), edges: [] }

  if (path.closed && useArcs) {
    const whole = fullCircleFit(path.points, tolerance)
    if (whole) {
      // Two half turns from the walk's start to its antipode: closed, no chord.
      const start = path.points[0]
      const opposite = { x: whole.cx * 2 - start.x, y: whole.cy * 2 - start.y }
      const bulge = whole.ccw ? 1 : -1
      return {
        points: [start, opposite],
        edges: [
          { a: 0, b: 1, bulge },
          { a: 1, b: 0, bulge },
        ],
      }
    }
  }

  // Breakpoints come from the simplified contour, which drops pixel chamfers;
  // validation always runs against the dense contour itself.
  let dense: Vec[]
  let keep: number[]
  if (path.closed) {
    const loop = closedKeep(path.points, tolerance)
    dense = loop.seq
    keep = pruneIndices(loop.seq, loop.keep, true, tolerance * 1.5)
  } else {
    dense = path.points
    keep = pruneIndices(path.points, openKeep(path.points, tolerance), false, tolerance * 1.5)
  }
  if (keep.length < 2) return { points: path.points.slice(), edges: [] }

  const seq = path.closed ? [...dense, dense[0]] : dense
  const kseq = path.closed ? [...keep, dense.length] : keep
  const lastPos = kseq.length - 1

  const points: Vec[] = []
  const edges: { a: number; b: number; bulge: number }[] = []
  const nodeAt = new Map<number, number>()

  const nodeFor = (position: number): number => {
    const key = path.closed && position === lastPos ? 0 : position
    const found = nodeAt.get(key)
    if (found !== undefined) return found
    const created = points.length
    points.push(seq[kseq[position]])
    nodeAt.set(key, created)
    return created
  }

  // Primitives are emitted left to right, so the next one always starts where the
  // previous one stopped: consecutive edges share a node, with no gap or overlap.
  let cursor = 0
  const emit = (end: number, bulge: number): void => {
    const a = nodeFor(cursor)
    const b = nodeFor(end)
    if (a !== b) edges.push({ a, b, bulge })
    cursor = end
  }

  /**
   * Recursive fit: take the whole run if a line or an arc covers it within
   * tolerance, otherwise split at the vertex that misses it worst and retry.
   *
   * Splitting at the worst deviation is what puts the break exactly on the corner,
   * and because each primitive is validated as emitted — not against a separate
   * best-fit circle — the geometry accepted is the geometry drawn.
   */
  const fit = (p: number, q: number, depth: number): void => {
    if (q <= p) return
    const i = kseq[p]
    const j = kseq[q]

    // Try the arc before the line: a shallow curve can be covered by a chord
    // within tolerance, and accepting that is what turns a smooth arc into a row
    // of facets. A bow no deeper than the tolerance itself is not worth an arc.
    if (useArcs) {
      const bulge = anchoredArc(seq, i, j)
      // A genuine curve bows in the middle. A run that only flicks away at its
      // ends is a corner, and a corner belongs to a break, not to an arc.
      if (bulge !== null && bowsInTheMiddle(seq, i, j)) {
        const bow = (Math.abs(bulge) * dist(seq[i], seq[j])) / 2
        // Arcs get half again the straight tolerance: an arc fitted to quantised
        // pixels carries about a pixel of radius error, and a chord through the
        // same pixels would be less faithful, not more.
        if (bow > tolerance && arcMiss(seq, i, j, bulge) <= tolerance * 1.5) {
          emit(q, bulge)
          return
        }
      }
    }

    if (lineFits(seq, i, j, tolerance)) {
      emit(q, 0)
      return
    }

    if (q - p < 2) {
      emit(q, 0)
      return
    }

    // Split at the sharpest turn: corners are where primitives must end, and
    // splitting at the widest gap instead chops a quarter circle into chords.
    let split = -1
    let sharpest = Infinity
    for (let r = p + 1; r < q; r++) {
      const before = seq[kseq[r - 1]]
      const here = seq[kseq[r]]
      const after = seq[kseq[r + 1]]
      const ax = here.x - before.x
      const ay = here.y - before.y
      const bx = after.x - here.x
      const by = after.y - here.y
      const la = Math.hypot(ax, ay)
      const lb = Math.hypot(bx, by)
      if (la < 1e-9 || lb < 1e-9) continue
      const cosine = (ax * bx + ay * by) / (la * lb)
      if (cosine < sharpest) {
        sharpest = cosine
        split = r
      }
    }
    if (split <= p || split >= q || depth > 48) split = (p + q) >> 1
    if (split <= p || split >= q) {
      emit(q, 0)
      return
    }

    fit(p, split, depth + 1)
    fit(split, q, depth + 1)
  }

  fit(0, lastPos, 0)

  // A loop that collapsed to a single point is meaningless.
  if (points.length < 2) return { points: path.points.slice(), edges: [] }

  const joined = mergePrimitives(points, edges, tolerance) ?? { points, edges }
  const trimmed = path.closed ? joined : trimEndStubs(joined, tolerance)

  return splitWideArcs(trimmed.points, trimmed.edges)
}

/** Keep only the nodes an edge list actually refers to, renumbered. */
function compact(
  points: Vec[],
  edges: { a: number; b: number; bulge: number }[],
): { points: Vec[]; edges: { a: number; b: number; bulge: number }[] } {
  const used = new Set<number>()
  for (const e of edges) {
    used.add(e.a)
    used.add(e.b)
  }
  const remap = new Map<number, number>()
  const kept: Vec[] = []
  for (const index of [...used].sort((x, y) => x - y)) {
    remap.set(index, kept.length)
    kept.push(points[index])
  }
  return {
    points: kept,
    edges: edges.map((e) => ({
      a: remap.get(e.a) as number,
      b: remap.get(e.b) as number,
      bulge: e.bulge,
    })),
  }
}

/**
 * Drop the stub a rounded pen cap leaves at the end of a tracked stroke.
 *
 * Thinning finishes a stroke with a two-pixel tail past the ink, which would
 * otherwise become a short edge and a node at every free end.
 */
export function trimEndStubs(
  graph: { points: Vec[]; edges: { a: number; b: number; bulge: number }[] },
  tolerance: number,
): { points: Vec[]; edges: { a: number; b: number; bulge: number }[] } {
  const limit = tolerance * 3
  const edges = graph.edges.slice()
  const isStub = (edge: { a: number; b: number; bulge: number }): boolean =>
    Math.abs(edge.bulge) < 1e-9 &&
    dist(graph.points[edge.a], graph.points[edge.b]) <= limit

  while (edges.length > 1 && isStub(edges[0])) edges.shift()
  while (edges.length > 1 && isStub(edges[edges.length - 1])) edges.pop()

  if (edges.length === graph.edges.length) return graph
  return compact(graph.points, edges)
}

/**
 * Join neighbouring edges that lie on the same straight line or the same circle.
 *
 * Quantised pixels can leave one quarter arc split into chords that each fit on
 * their own. Merging them back is what turns a faceted trace into the single arc
 * that was drawn. Returns null when nothing merged.
 */
export function mergePrimitives(
  points: Vec[],
  edges: { a: number; b: number; bulge: number }[],
  tolerance: number,
): { points: Vec[]; edges: { a: number; b: number; bulge: number }[] } | null {
  if (edges.length < 2) return null

  /** Bulge of a→c if it continues the geometry of a→b→c, else null. */
  const join = (a: Vec, mid: Vec, c: Vec, first: number, second: number): number | null => {
    const arc1 = arcInfo(a, mid, first)
    const arc2 = arcInfo(mid, c, second)

    if (!arc1 && !arc2) {
      return pointSegmentDistance(mid, a, c) <= tolerance ? 0 : null
    }

    if (arc1 && arc2) {
      if (Math.sign(arc1.sweep) !== Math.sign(arc2.sweep)) return null
      if (Math.abs(arc1.radius - arc2.radius) > tolerance) return null
      if (dist(arc1.center, arc2.center) > tolerance) return null
    } else {
      // A straight piece can only continue an arc if it actually starts or ends
      // on that arc's circle.
      const arc = (arc1 ?? arc2) as { center: Vec; radius: number }
      const lineEnd = arc1 ? c : a
      if (Math.abs(dist(lineEnd, arc.center) - arc.radius) > tolerance * 1.5) return null
    }

    const bulge = bulgeFrom3Points(a, mid, c)
    if (bulge === null) return 0
    const info = arcInfo(a, c, bulge)
    if (!info || Math.abs(info.sweep) > Math.PI * 2 - 0.05) return null
    // Too flat to be anything but a line.
    if (Math.abs(bulge) * dist(a, c) * 0.5 <= tolerance) return 0
    return bulge
  }

  let work = edges.map((e) => ({ ...e }))
  let any = false

  for (let pass = 0; pass < 64; pass++) {
    const out: typeof work = []
    let changed = false
    for (let i = 0; i < work.length; i++) {
      const edge = work[i]
      const next = work[i + 1]
      if (next && edge.b === next.a) {
        const bulge = join(points[edge.a], points[edge.b], points[next.b], edge.bulge, next.bulge)
        if (bulge !== null) {
          out.push({ a: edge.a, b: next.b, bulge })
          changed = true
          any = true
          i++
          continue
        }
      }
      out.push(edge)
    }
    work = out
    if (!changed) break
  }

  if (!any) return null

  // Drop the nodes the merge left unused.
  return compact(points, work)
}

/**
 * Bulge of the arc through the run's own endpoints.
 *
 * The circle is fitted to every point of the run rather than to three of them,
 * then the bulge is solved *from that radius and the chord*. Deriving it this way
 * keeps the circle the fit was judged on and the circle the edge draws the same
 * one — a least-squares circle with a three-point bulge between its ends would be
 * a different arc, and would silently drift off the ink.
 */
export function anchoredArc(dense: Vec[], i: number, j: number): number | null {
  if (j - i < 4) return null
  const a = dense[i]
  const b = dense[j]
  const chord = dist(a, b)
  if (chord < 1e-9) return null

  const circle = circleFit(dense, i, j)
  if (!circle || chord >= 2 * circle.r) {
    // Too short a run, or too flat to fit a circle: fall back to the apex.
    let apex = -1
    let far = -Infinity
    for (let k = i + 1; k < j; k++) {
      const d = pointSegmentDistance(dense[k], a, b)
      if (d > far) {
        far = d
        apex = k
      }
    }
    if (apex < 0 || far < 1e-9) return null
    return bulgeFrom3Points(a, dense[apex], b)
  }

  // Direction and extent of travel around the fitted circle.
  let sweep = 0
  let sign = 0
  let previous = Math.atan2(a.y - circle.cy, a.x - circle.cx)
  for (let k = i + 1; k <= j; k++) {
    const angle = Math.atan2(dense[k].y - circle.cy, dense[k].x - circle.cx)
    const delta = wrapPi(angle - previous)
    if (Math.abs(delta) > 1e-9) {
      const s = Math.sign(delta)
      if (sign === 0) sign = s
      else if (s !== sign) return null
    }
    sweep += delta
    previous = angle
  }
  if (sign === 0) return null
  if (Math.abs(sweep) > Math.PI * 2 - 1e-3) return null // a full turn is a circle

  // |b| solves r = c(1 + b²) / (4|b|): the small root is the minor arc, the large
  // one the major arc past half a turn.
  const k = (4 * circle.r) / chord
  if (k < 2) return null
  const root = Math.sqrt(k * k - 4)
  const minor = (k - root) / 2
  const major = (k + root) / 2
  if (minor <= 1e-9) return null
  const size = Math.abs(sweep) <= Math.PI ? minor : major

  return sign * size
}

/** Is the run's widest deviation from its own chord somewhere in the middle? */
export function bowsInTheMiddle(dense: Vec[], i: number, j: number): boolean {
  const span = j - i
  if (span < 6) return true
  let apex = -1
  let far = -Infinity
  for (let k = i + 1; k < j; k++) {
    const d = pointSegmentDistance(dense[k], dense[i], dense[j])
    if (d > far) {
      far = d
      apex = k
    }
  }
  if (apex < 0) return true
  const margin = Math.max(2, Math.round(span * 0.15))
  return apex >= i + margin && apex <= j - margin
}

/**
 * Worst distance from the emitted arc to the contour.
 *
 * A point near the circle but outside the swept sector is not on the arc, however
 * small its radial error — that is what stops a major arc being read as a minor
 * one through the same chord.
 */
export function arcMiss(dense: Vec[], i: number, j: number, bulge: number): number {
  const info = arcInfo(dense[i], dense[j], bulge)
  if (!info) return Infinity

  const sign = info.sweep > 0 ? 1 : -1
  // Slack at the ends of about a pixel of arc: the anchored sweep is measured
  // between three sampled points, so it can land a hair short of the contour.
  const limit = Math.abs(info.sweep) + Math.max(0.05, 2.5 / info.radius)
  let worst = 0

  for (let k = i; k <= j; k++) {
    const p = dense[k]
    const radial = Math.abs(Math.hypot(p.x - info.center.x, p.y - info.center.y) - info.radius)
    const angle = Math.atan2(p.y - info.center.y, p.x - info.center.x)
    const progress = mod2pi((angle - info.startAngle) * sign)
    const miss = progress > limit ? Infinity : radial
    if (miss > worst) worst = miss
    if (worst === Infinity) break
  }

  return worst
}

/* ------------------------------------------------------------------ *
 * Orchestration
 * ------------------------------------------------------------------ */

export interface TraceRequest {
  mode: TraceMode
  /** Simplification tolerance in pixels. */
  tolerance: number
  /** Drop contours smaller than this many square pixels. */
  minArea: number
  useArcs: boolean
  invert: boolean
}

/** Full pipeline from a luminance image to traced pixel-space paths. */
export function traceImage(
  lum: Uint8Array,
  w: number,
  h: number,
  request: TraceRequest,
): TracedPath[] {
  const threshold = otsu(lum)
  const mask = buildMask(lum, w, h, threshold, request.invert)

  if (request.mode === 'centre') {
    const smoothed = smoothMask(mask, w, h)
    const skeleton = pruneSpurs(cleanSkeleton(thin(smoothed, w, h), w, h), w, h)
    // Drop one- and two-pixel spurs: those are thinning debris, not strokes.
    return traceSkeleton(skeleton, w, h).filter(
      (path) => path.points.length >= 4 || path.closed,
    )
  }

  return traceOutlines(mask, w, h, request.minArea).map((points) => ({ points, closed: true }))
}
