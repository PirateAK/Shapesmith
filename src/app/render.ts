import { arcInfo } from '../geom/arc'
import type { Editor } from './editor'
import type { Doc, Vec } from '../geom/types'
import { formatLength, formatLengthWithUnit, gridStepMm, type Unit } from './units'

export interface View {
  /** CSS pixels */
  w: number
  h: number
}

/** How long a turn stays on the canvas after the step, in milliseconds. */
export const TURN_CUE_MS = 900

export const COLORS = {
  bg: '#f6f6f3',
  gridMinor: '#e4e4de',
  gridMajor: '#cfcfc7',
  axisX: '#e0a0a0',
  axisY: '#a3b2dd',
  edge: '#22242b',
  selected: '#e07a1f',
  node: '#22242b',
  marker: '#7c3aed',
  snap: '#db2777',
  preview: '#0b93c7',
  band: 'rgba(59,130,246,0.10)',
  bandStroke: '#3b82f6',
  frame: '#8d97ad',
  /** The compensated cut path — a different job, so a different colour. */
  cut: '#0f766e',
  /** A place the cut path crosses itself or another contour. */
  alert: '#d81e2c',
  /** A measurement: a reading, not part of the drawing. */
  measure: '#7c3aed',
  frameAxis: '#b7c1d4',
}

/** Minor grid spacing in millimetres for the current zoom and unit. */
export function gridStepFor(zoom: number, unit: Unit = 'mm'): number {
  return gridStepMm(zoom, unit)
}

export function worldToScreen(ed: Editor, p: Vec, view: View): Vec {
  return {
    x: (p.x - ed.cam.x) * ed.cam.zoom + view.w / 2,
    y: view.h / 2 - (p.y - ed.cam.y) * ed.cam.zoom,
  }
}

export function screenToWorld(ed: Editor, p: Vec, view: View): Vec {
  return {
    x: (p.x - view.w / 2) / ed.cam.zoom + ed.cam.x,
    y: (view.h / 2 - p.y) / ed.cam.zoom + ed.cam.y,
  }
}

function strokeEdge(
  ctx: CanvasRenderingContext2D,
  doc: Doc,
  aId: string,
  bId: string,
  bulge: number,
  view: View,
  ed: Editor,
): void {
  const a = doc.nodes[aId]
  const b = doc.nodes[bId]
  if (!a || !b) return
  const sa = worldToScreen(ed, a, view)
  const sb = worldToScreen(ed, b, view)
  const info = arcInfo(a, b, bulge)

  ctx.beginPath()
  if (!info) {
    ctx.moveTo(sa.x, sa.y)
    ctx.lineTo(sb.x, sb.y)
  } else {
    const center = worldToScreen(ed, info.center, view)
    // Screen y is flipped, so document angles are negated and CCW becomes
    // "anticlockwise" only when the document sweep is positive.
    const start = -info.startAngle
    const end = start - info.sweep
    ctx.arc(center.x, center.y, info.radius * ed.cam.zoom, start, end, info.sweep > 0)
  }
  ctx.stroke()
}

export interface DrawOptions {
  /** Exports leave the reference photograph out. */
  underlay?: boolean
  /** Working aids — crossing marks, the turn arc — are left out of a PNG. */
  checks?: boolean
}

export function draw(
  ctx: CanvasRenderingContext2D,
  ed: Editor,
  view: View,
  opts: DrawOptions = {},
): void {
  const { doc, sel } = ed

  ctx.save()
  ctx.fillStyle = COLORS.bg
  ctx.fillRect(0, 0, view.w, view.h)

  drawGrid(ctx, ed, view)
  if (opts.underlay !== false) drawUnderlay(ctx, ed, view)
  drawFrame(ctx, ed, view)

  // The cut path, under the drawing: you are reading the line you drew, and the
  // dashed teal beside it is where the bit will actually go.
  const cut = ed.kerf.mode === 'off' ? null : ed.cutPath()
  if (cut) {
    ctx.save()
    ctx.setLineDash([7, 5])
    ctx.lineWidth = 1.8
    ctx.strokeStyle = COLORS.cut
    ctx.lineCap = 'round'
    for (const e of Object.values(cut.edges)) {
      strokeEdge(ctx, cut, e.a, e.b, e.bulge, view, ed)
    }
    ctx.restore()
  }

  // Edges
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.lineWidth = 1.6
  ctx.strokeStyle = COLORS.edge
  for (const e of Object.values(doc.edges)) {
    if (sel.edges.has(e.id)) continue
    strokeEdge(ctx, doc, e.a, e.b, e.bulge, view, ed)
  }

  ctx.strokeStyle = COLORS.selected
  ctx.lineWidth = 2.6
  for (const id of sel.edges) {
    const e = doc.edges[id]
    if (e) strokeEdge(ctx, doc, e.a, e.b, e.bulge, view, ed)
  }

  // Preview geometry for the in-progress tool
  drawPreview(ctx, ed, view)
  // A measurement and the size box are working aids: an export leaves them out.
  if (opts.checks !== false) drawMeasure(ctx, ed, view)

  // Crossings in the exported path: a file with one of these cuts material the
  // design says should stay, so the spot is marked where it happens.
  for (const issue of opts.checks === false ? [] : ed.pathCheck().issues) {
    const p = worldToScreen(ed, issue.point, view)
    if (p.x < -20 || p.y < -20 || p.x > view.w + 20 || p.y > view.h + 20) continue
    ctx.save()
    ctx.strokeStyle = COLORS.alert
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.arc(p.x, p.y, 9, 0, Math.PI * 2)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(p.x - 4.5, p.y - 4.5)
    ctx.lineTo(p.x + 4.5, p.y + 4.5)
    ctx.moveTo(p.x + 4.5, p.y - 4.5)
    ctx.lineTo(p.x - 4.5, p.y + 4.5)
    ctx.stroke()
    ctx.restore()
  }

  // Nodes
  for (const n of Object.values(doc.nodes)) {
    const p = worldToScreen(ed, n, view)
    const deg = ed.degreeOf(n.id)
    const selected = sel.nodes.has(n.id)
    const hovered = ed.hover.node === n.id

    if (deg === 0) {
      ctx.strokeStyle = selected ? COLORS.selected : COLORS.marker
      ctx.lineWidth = 1.8
      ctx.beginPath()
      ctx.moveTo(p.x - 5, p.y)
      ctx.lineTo(p.x + 5, p.y)
      ctx.moveTo(p.x, p.y - 5)
      ctx.lineTo(p.x, p.y + 5)
      ctx.stroke()
      continue
    }

    ctx.beginPath()
    ctx.arc(p.x, p.y, deg >= 2 ? 3.4 : 3, 0, Math.PI * 2)
    if (deg >= 2) {
      ctx.fillStyle = selected ? COLORS.selected : COLORS.node
      ctx.fill()
    } else {
      ctx.fillStyle = COLORS.bg
      ctx.fill()
      ctx.strokeStyle = selected ? COLORS.selected : COLORS.node
      ctx.lineWidth = 1.8
      ctx.stroke()
    }
    if (hovered) {
      ctx.beginPath()
      ctx.arc(p.x, p.y, 7, 0, Math.PI * 2)
      ctx.strokeStyle = COLORS.preview
      ctx.lineWidth = 1.2
      ctx.stroke()
    }
  }

  // Holding tabs placed by hand: a solid bridge lying along the outline, with the
  // cut stopping at each end of it. Drawn on the drawing rather than on the cut
  // path so the mark sits where it was clicked.
  const tabMarks = ed.tabMarks()
  if (tabMarks.length > 0) {
    const half = Math.max(1.5, ed.doc.tabs.width / 2)
    ctx.save()
    ctx.strokeStyle = COLORS.cut
    ctx.lineWidth = 3.4
    ctx.lineCap = 'butt'
    for (const mark of tabMarks) {
      const from = worldToScreen(ed, { x: mark.point.x - mark.tangent.x * half, y: mark.point.y - mark.tangent.y * half }, view)
      const to = worldToScreen(ed, { x: mark.point.x + mark.tangent.x * half, y: mark.point.y + mark.tangent.y * half }, view)
      ctx.beginPath()
      ctx.moveTo(from.x, from.y)
      ctx.lineTo(to.x, to.y)
      ctx.stroke()

      // The two ends of the bridge are where the bit lifts, so they get a tick.
      ctx.lineWidth = 1.4
      const tick = 5
      for (const end of [from, to]) {
        ctx.beginPath()
        ctx.moveTo(end.x - mark.tangent.y * tick, end.y + mark.tangent.x * tick)
        ctx.lineTo(end.x + mark.tangent.y * tick, end.y - mark.tangent.x * tick)
        ctx.stroke()
      }
    }
    ctx.restore()
  }

  // The pivot the rotate tool turns about: the selection centre, or the point
  // set with Alt-click. Drawn differently so a pivot on a joint reads as aimed.
  if (ed.tool === 'rotate') {
    const pivot = ed.rotationPivot()
    if (pivot) {
      const p = worldToScreen(ed, pivot, view)
      const aimed = !!ed.rotatePivot
      ctx.save()
      ctx.strokeStyle = aimed ? COLORS.snap : COLORS.selected
      ctx.lineWidth = 1.6
      ctx.beginPath()
      ctx.arc(p.x, p.y, aimed ? 7 : 6, 0, Math.PI * 2)
      ctx.moveTo(p.x - 11, p.y)
      ctx.lineTo(p.x + 11, p.y)
      ctx.moveTo(p.x, p.y - 11)
      ctx.lineTo(p.x, p.y + 11)
      ctx.stroke()
      if (aimed) {
        ctx.beginPath()
        ctx.arc(p.x, p.y, 2, 0, Math.PI * 2)
        ctx.fillStyle = COLORS.snap
        ctx.fill()
      }
      ctx.restore()
    }
  }

  if (opts.checks !== false) drawSelectionSize(ctx, ed, view)

  // The turn just made: an arc from where the point was to where it went, with
  // the angle written on it, fading out so the result is left clean.
  if (opts.checks !== false) drawTurnCue(ctx, ed, view)

  // Rubber-band selection
  const drag = ed.drag
  if (drag && drag.kind === 'band') {
    const x = Math.min(drag.startScreen.x, drag.cursorScreen.x)
    const y = Math.min(drag.startScreen.y, drag.cursorScreen.y)
    const w = Math.abs(drag.cursorScreen.x - drag.startScreen.x)
    const h = Math.abs(drag.cursorScreen.y - drag.startScreen.y)
    ctx.fillStyle = COLORS.band
    ctx.fillRect(x, y, w, h)
    ctx.strokeStyle = COLORS.bandStroke
    ctx.lineWidth = 1
    ctx.strokeRect(x, y, w, h)
  }

  // Snap indicator on top of everything. The rotate tool only shows it while it
  // is aiming (Alt) or the pivot is being dragged, so a plain turn is not
  // decorated with a ring that means nothing.
  const anchor = ed.snapAnchor
  const snapping =
    drag?.kind === 'move' ||
    drag?.kind === 'pivot' ||
    (ed.tool !== 'select' && ed.tool !== 'rotate' && ed.tool !== 'sketch') ||
    (ed.tool === 'rotate' && ed.aiming)
  if (anchor && snapping) {
    const p = worldToScreen(ed, anchor, view)
    ctx.strokeStyle = COLORS.snap
    ctx.lineWidth = 1.6
    ctx.beginPath()
    ctx.arc(p.x, p.y, 8, 0, Math.PI * 2)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(p.x - 11, p.y)
    ctx.lineTo(p.x - 8, p.y)
    ctx.moveTo(p.x + 8, p.y)
    ctx.lineTo(p.x + 11, p.y)
    ctx.stroke()
  }

  ctx.restore()
}

/**
 * The arc of the last turn.
 *
 * Sampled in world space and converted point by point, so the sweep matches the
 * rotation the geometry actually took rather than a screen-space guess at it.
 */
function drawTurnCue(ctx: CanvasRenderingContext2D, ed: Editor, view: View): void {
  const cue = ed.turnCue
  if (!cue) return

  const age = performance.now() - cue.at
  if (age < 0 || age > TURN_CUE_MS) return
  const fade = 1 - age / TURN_CUE_MS

  const radius = Math.hypot(cue.from.x - cue.pivot.x, cue.from.y - cue.pivot.y)
  if (!(radius > 1e-9)) return

  const start = Math.atan2(cue.from.y - cue.pivot.y, cue.from.x - cue.pivot.x)
  const sweep = (cue.degrees * Math.PI) / 180
  const steps = Math.max(10, Math.ceil(Math.abs(cue.degrees) / 3))

  const at = (angle: number): Vec =>
    worldToScreen(
      ed,
      { x: cue.pivot.x + Math.cos(angle) * radius, y: cue.pivot.y + Math.sin(angle) * radius },
      view,
    )

  ctx.save()
  ctx.globalAlpha = Math.max(0, Math.min(1, fade * 1.4))
  ctx.strokeStyle = COLORS.selected
  ctx.lineWidth = 1.6
  ctx.setLineDash([5, 4])
  ctx.beginPath()
  for (let i = 0; i <= steps; i++) {
    const p = at(start + (sweep * i) / steps)
    if (i === 0) ctx.moveTo(p.x, p.y)
    else ctx.lineTo(p.x, p.y)
  }
  ctx.stroke()

  // Ticks at both ends, so the sweep has two ends you can see.
  ctx.setLineDash([])
  for (const angle of [start, start + sweep]) {
    const p = at(angle)
    const pivot = worldToScreen(ed, cue.pivot, view)
    const dx = p.x - pivot.x
    const dy = p.y - pivot.y
    const len = Math.hypot(dx, dy) || 1
    ctx.beginPath()
    ctx.moveTo(p.x, p.y)
    ctx.lineTo(p.x - (dx / len) * 7, p.y - (dy / len) * 7)
    ctx.stroke()
  }

  // The angle itself, just outside the middle of the sweep.
  const mid = at(start + sweep / 2)
  const pivotScreen = worldToScreen(ed, cue.pivot, view)
  const mx = mid.x - pivotScreen.x
  const my = mid.y - pivotScreen.y
  const mlen = Math.hypot(mx, my) || 1
  ctx.font = '600 12px ui-sans-serif, system-ui, sans-serif'
  ctx.fillStyle = COLORS.selected
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'center'
  ctx.fillText(`${Number(cue.degrees.toFixed(2))}°`, mid.x + (mx / mlen) * 12, mid.y + (my / mlen) * 12)
  ctx.restore()
}

/** Reference image, faded and drawn under the geometry and the board. */
function drawUnderlay(ctx: CanvasRenderingContext2D, ed: Editor, view: View): void {
  const img = ed.doc.image
  const element = ed.imageElement
  if (!img || !element || !img.visible) return

  const bl = worldToScreen(ed, { x: img.x, y: img.y }, view)
  const tr = worldToScreen(ed, { x: img.x + img.width, y: img.y + img.height }, view)
  const x = Math.min(bl.x, tr.x)
  const y = Math.min(bl.y, tr.y)
  const w = Math.abs(tr.x - bl.x)
  const h = Math.abs(tr.y - bl.y)
  if (w < 1 || h < 1) return

  ctx.save()
  ctx.globalAlpha = Math.min(1, Math.max(0, img.opacity))
  ctx.drawImage(element, x, y, w, h)
  ctx.restore()

  ctx.save()
  ctx.setLineDash([4, 4])
  ctx.strokeStyle = 'rgba(120,124,138,0.55)'
  ctx.lineWidth = 1
  ctx.strokeRect(x, y, w, h)
  ctx.restore()
}

/**
 * The board: a dashed guide rectangle with corner ticks, its centre lines (the
 * mirror axes) and its size. Never part of an export.
 */
function drawFrame(ctx: CanvasRenderingContext2D, ed: Editor, view: View): void {
  const frame = ed.doc.frame
  if (!frame) return

  const bl = worldToScreen(ed, { x: frame.x, y: frame.y }, view)
  const tr = worldToScreen(ed, { x: frame.x + frame.width, y: frame.y + frame.height }, view)
  const x0 = Math.min(bl.x, tr.x)
  const y0 = Math.min(bl.y, tr.y)
  const w = Math.abs(tr.x - bl.x)
  const h = Math.abs(tr.y - bl.y)
  if (w < 2 || h < 2) return

  ctx.save()
  ctx.setLineDash([7, 5])
  ctx.strokeStyle = COLORS.frame
  ctx.lineWidth = 1.2
  ctx.strokeRect(x0, y0, w, h)

  // Mirror axes
  ctx.setLineDash([2, 6])
  ctx.strokeStyle = COLORS.frameAxis
  ctx.beginPath()
  ctx.moveTo(x0 + w / 2, y0)
  ctx.lineTo(x0 + w / 2, y0 + h)
  ctx.moveTo(x0, y0 + h / 2)
  ctx.lineTo(x0 + w, y0 + h / 2)
  ctx.stroke()

  // Corner ticks
  ctx.setLineDash([])
  ctx.strokeStyle = COLORS.frame
  ctx.lineWidth = 1.6
  const tick = Math.min(12, Math.max(6, Math.min(w, h) / 8))
  const corners: [number, number, number, number][] = [
    [x0, y0, 1, 1],
    [x0 + w, y0, -1, 1],
    [x0 + w, y0 + h, -1, -1],
    [x0, y0 + h, 1, -1],
  ]
  for (const [cx, cy, sx, sy] of corners) {
    ctx.beginPath()
    ctx.moveTo(cx + sx * tick, cy)
    ctx.lineTo(cx, cy)
    ctx.lineTo(cx, cy + sy * tick)
    ctx.stroke()
  }

  // Size label, only when there is room to read it
  if (w > 96) {
    ctx.fillStyle = COLORS.frame
    ctx.font = '11px ui-sans-serif, system-ui, sans-serif'
    ctx.textBaseline = 'alphabetic'
    const label = `${formatLength(frame.width, ed.unit)} × ${formatLengthWithUnit(frame.height, ed.unit)}`
    ctx.fillText(label, x0 + 2, Math.max(11, y0 - 6))
  }

  ctx.restore()
}

function drawGrid(ctx: CanvasRenderingContext2D, ed: Editor, view: View): void {
  const step = gridStepFor(ed.cam.zoom, ed.unit)
  const major = step * 5
  const topLeft = screenToWorld(ed, { x: 0, y: 0 }, view)
  const bottomRight = screenToWorld(ed, { x: view.w, y: view.h }, view)

  const startX = Math.floor(topLeft.x / step) * step
  const startY = Math.floor(bottomRight.y / step) * step

  ctx.lineWidth = 1
  for (let x = startX; x <= bottomRight.x; x += step) {
    const isMajor = Math.abs(x / major - Math.round(x / major)) < 1e-6
    if (Math.abs(x) < 1e-9) continue
    ctx.strokeStyle = isMajor ? COLORS.gridMajor : COLORS.gridMinor
    const sx = Math.round(worldToScreen(ed, { x, y: 0 }, view).x) + 0.5
    ctx.beginPath()
    ctx.moveTo(sx, 0)
    ctx.lineTo(sx, view.h)
    ctx.stroke()
  }
  for (let y = startY; y <= topLeft.y; y += step) {
    const isMajor = Math.abs(y / major - Math.round(y / major)) < 1e-6
    if (Math.abs(y) < 1e-9) continue
    ctx.strokeStyle = isMajor ? COLORS.gridMajor : COLORS.gridMinor
    const sy = Math.round(worldToScreen(ed, { x: 0, y }, view).y) + 0.5
    ctx.beginPath()
    ctx.moveTo(0, sy)
    ctx.lineTo(view.w, sy)
    ctx.stroke()
  }

  // Axes, matching the red X / blue Y in the sketch
  const origin = worldToScreen(ed, { x: 0, y: 0 }, view)
  ctx.lineWidth = 1.2
  ctx.strokeStyle = COLORS.axisX
  ctx.beginPath()
  ctx.moveTo(0, Math.round(origin.y) + 0.5)
  ctx.lineTo(view.w, Math.round(origin.y) + 0.5)
  ctx.stroke()
  ctx.strokeStyle = COLORS.axisY
  ctx.beginPath()
  ctx.moveTo(Math.round(origin.x) + 0.5, 0)
  ctx.lineTo(Math.round(origin.x) + 0.5, view.h)
  ctx.stroke()
}

/** A label with a paper-coloured halo, so it stays readable over geometry. */
function drawLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  colour: string,
): void {
  ctx.save()
  ctx.font = '12px ui-sans-serif, system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineWidth = 3.5
  ctx.strokeStyle = 'rgba(246,246,243,0.92)'
  ctx.strokeText(text, x, y)
  ctx.fillStyle = colour
  ctx.fillText(text, x, y)
  ctx.restore()
}

/**
 * How big the selection is: a faint box round it and its width × height.
 *
 * Drawn every frame rather than only when the pointer comes up, so the numbers
 * stay true through a drag, a turn or a nudge — the box is the readout, not a
 * report of the last thing you did.
 */
function drawSelectionSize(ctx: CanvasRenderingContext2D, ed: Editor, view: View): void {
  const box = ed.selectionBounds()
  if (!box) return
  const width = box.maxX - box.minX
  const height = box.maxY - box.minY
  if (width < 0.01 && height < 0.01) return

  const bl = worldToScreen(ed, { x: box.minX, y: box.minY }, view)
  const tr = worldToScreen(ed, { x: box.maxX, y: box.maxY }, view)
  const x0 = Math.min(bl.x, tr.x)
  const y0 = Math.min(bl.y, tr.y)
  const w = Math.abs(tr.x - bl.x)
  const h = Math.abs(tr.y - bl.y)

  ctx.save()
  ctx.globalAlpha = 0.45
  ctx.strokeStyle = COLORS.selected
  ctx.lineWidth = 1
  ctx.setLineDash([3, 4])
  ctx.strokeRect(x0 + 0.5, y0 + 0.5, w, h)
  ctx.restore()

  // Corner handles, hanging just outside the box so the joint at a corner stays
  // grabbable. Filled rather than hollow: at a glance they read as things you can
  // take hold of, not as more of the drawing.
  for (const handle of ed.resizeHandles()) {
    const size = 7
    ctx.save()
    ctx.fillStyle = COLORS.bg
    ctx.strokeStyle = COLORS.selected
    ctx.lineWidth = 1.4
    ctx.beginPath()
    ctx.rect(handle.screen.x - size / 2, handle.screen.y - size / 2, size, size)
    ctx.fill()
    ctx.stroke()
    ctx.restore()
  }

  const label = `${formatLength(width, ed.unit)} × ${formatLengthWithUnit(height, ed.unit)}`
  const lx = Math.min(Math.max(x0 + w / 2, 46), Math.max(46, view.w - 46))
  const ly = Math.min(y0 + h + 13, view.h - 8)
  drawLabel(ctx, label, lx, ly, COLORS.selected)
}

/**
 * The measurement: the two points, the span, and the legs that show how it splits.
 *
 * Drawn while the second point is still being chosen (from the placed point to the
 * cursor) and afterwards for the reading that was taken, so a measure is never a
 * value you had to remember.
 */
function drawMeasure(ctx: CanvasRenderingContext2D, ed: Editor, view: View): void {
  const pending = ed.pending
  const live =
    ed.tool === 'measure' && pending && pending.pts.length === 1
      ? {
          a: pending.pts[0],
          b: ed.snapAnchor ? { x: ed.snapAnchor.x, y: ed.snapAnchor.y } : ed.mouse,
        }
      : null
  const pair = live ?? ed.measurement
  if (!pair) return

  const a = worldToScreen(ed, pair.a, view)
  const b = worldToScreen(ed, pair.b, view)
  const corner = { x: b.x, y: a.y }

  // Across and up, as thin dotted legs, so the two components are visible.
  ctx.save()
  ctx.strokeStyle = COLORS.frame
  ctx.lineWidth = 1
  ctx.setLineDash([2, 4])
  ctx.beginPath()
  ctx.moveTo(a.x, a.y)
  ctx.lineTo(corner.x, corner.y)
  ctx.lineTo(b.x, b.y)
  ctx.stroke()
  ctx.setLineDash([])
  ctx.restore()

  const angle = Math.atan2(b.y - a.y, b.x - a.x)

  ctx.save()
  ctx.strokeStyle = COLORS.measure
  ctx.lineWidth = 1.6
  ctx.setLineDash([6, 4])
  ctx.beginPath()
  ctx.moveTo(a.x, a.y)
  ctx.lineTo(b.x, b.y)
  ctx.stroke()
  ctx.setLineDash([])

  // A tick across each end, so the two points being measured are unambiguous.
  const tick = 6
  const nx = -Math.sin(angle) * tick
  const ny = Math.cos(angle) * tick
  for (const p of [a, b]) {
    ctx.beginPath()
    ctx.moveTo(p.x + nx, p.y + ny)
    ctx.lineTo(p.x - nx, p.y - ny)
    ctx.stroke()
  }

  ctx.fillStyle = COLORS.measure
  for (const p of [a, b]) {
    ctx.beginPath()
    ctx.arc(p.x, p.y, 2.6, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.restore()

  const length = Math.hypot(pair.b.x - pair.a.x, pair.b.y - pair.a.y)
  if (length < 1e-9) return

  const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  const labelX = middle.x + Math.sin(angle) * 15
  const labelY = middle.y - Math.cos(angle) * 15
  drawLabel(ctx, `${formatLength(length, ed.unit)} ${ed.unit}`, labelX, labelY, COLORS.measure)

  // Only when the legs are long enough on screen that the numbers do not collide.
  const across = Math.abs(b.x - a.x)
  const up = Math.abs(b.y - a.y)
  if (across > 48) {
    drawLabel(
      ctx,
      formatLength(Math.abs(pair.b.x - pair.a.x), ed.unit),
      (a.x + b.x) / 2,
      a.y + (b.y > a.y ? 11 : -11),
      COLORS.frame,
    )
  }
  if (up > 48) {
    drawLabel(
      ctx,
      formatLength(Math.abs(pair.b.y - pair.a.y), ed.unit),
      b.x + 18,
      (a.y + b.y) / 2,
      COLORS.frame,
    )
  }
}

function drawPreview(ctx: CanvasRenderingContext2D, ed: Editor, view: View): void {
  // A freehand stroke, while it is being drawn: the ink, before it is read.
  const stroke = ed.drag?.kind === 'stroke' ? ed.drag.points : null
  if (stroke && stroke.length > 1) {
    ctx.save()
    ctx.strokeStyle = COLORS.preview
    ctx.lineWidth = 2
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.beginPath()
    const first = worldToScreen(ed, stroke[0], view)
    ctx.moveTo(first.x, first.y)
    for (let i = 1; i < stroke.length; i++) {
      const p = worldToScreen(ed, stroke[i], view)
      ctx.lineTo(p.x, p.y)
    }
    ctx.stroke()
    ctx.restore()
  }

  const polylines = ed.previewPolylines()
  if (polylines.length === 0) return
  ctx.strokeStyle = COLORS.preview
  ctx.lineWidth = 1.6
  ctx.setLineDash([5, 4])
  for (const pts of polylines) {
    if (pts.length < 2) continue
    ctx.beginPath()
    const first = worldToScreen(ed, pts[0], view)
    ctx.moveTo(first.x, first.y)
    for (let i = 1; i < pts.length; i++) {
      const s = worldToScreen(ed, pts[i], view)
      ctx.lineTo(s.x, s.y)
    }
    ctx.stroke()
  }
  ctx.setLineDash([])

  // The points already placed, so a half-drawn arc shows where its two ends are
  // while the pointer bows the curve between them.
  for (const point of ed.pending?.pts ?? []) {
    const p = worldToScreen(ed, point, view)
    ctx.beginPath()
    ctx.arc(p.x, p.y, 3, 0, Math.PI * 2)
    ctx.fillStyle = COLORS.bg
    ctx.fill()
    ctx.strokeStyle = COLORS.preview
    ctx.lineWidth = 1.4
    ctx.stroke()
  }
}
