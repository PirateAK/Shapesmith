/**
 * The cut preview: what the bit leaves behind.
 *
 * Two views of the same job, because they answer different questions.
 *
 * **Plan** is the drawing seen from above with the removed material shaded: the
 * band is as wide as the bit cuts at that depth, so a 90° V-bit at 1 mm draws a
 * 2 mm groove through the middle of a 3 mm letter stroke and you can see it. This
 * is the view for checking whether a font or a narrow gap survives.
 *
 * **3D** is the same job as a shaded relief, built from the bit's profile rather
 * than from a mesh: the surface height at any point depends only on how far that
 * point is from the path, so it is one distance field and one pass of shading.
 * It shows the V-grooves narrowing to nothing, the flat channels of an endmill and
 * the rounded trough of a ball nose, which is what makes a lettering job legible.
 *
 * Neither view simulates the machine. There is no toolpath, no stepover, no
 * order of cuts: it is the shape the cutter makes where the drawing says to cut.
 */

import {
  BIT_KINDS,
  BUILT_IN_BITS,
  bitSectionSvg,
  describeBit,
  widthAtDepth,
  type BitKind,
  type BitProfile,
} from '../geom/bit'
import { docBounds } from '../geom/doc'
import { buildHeightField, mergeHeightFields } from '../geom/heightfield'
import { DEFAULT_VIEW, readZScale, renderRelief, shadeField, type ReliefView } from '../geom/reliefview'
import {
  contourPolyline,
  effectiveCutDepth,
  layeredContours,
  OPERATION_ORDER,
  type CutOperation,
} from '../geom/layers'
import { contourRuns, placedTabs, tabSpans } from '../geom/tabs'
import type { Box, Vec } from '../geom/types'
import { isBuiltInBit, listBits, removeBit, saveBit } from './bits'
import { newId } from './db'
import type { Editor } from './editor'
import { formatField, formatLengthWithUnit, parseField } from './units'

const $ = <T extends HTMLElement>(selector: string): T => {
  const el = document.querySelector<T>(selector)
  if (!el) throw new Error(`Missing element: ${selector}`)
  return el
}

export interface PreviewHandle {
  show: () => void
  /** Redraw from the drawing as it stands. Does nothing while the window is shut. */
  repaint: () => void
}

type View = 'plan' | 'solid'

/** What the window is showing: one pass, or the whole job as the machine cuts it. */
type PassChoice = CutOperation | 'job'

/** What each pass is cut with when the drawing has not said otherwise. */
const DEFAULT_BIT_IDS: Record<CutOperation, string> = {
  engrave: 'builtin-v-90',
  inside: 'builtin-flat-6',
  outside: 'builtin-flat-6',
}

/**
 * One colour per operation, so a whole-job plan can be read at a glance.
 *
 * `edge` is what makes the cut readable at plaque scale: a 6 mm bit on a 900 mm
 * board is about five pixels wide, and a pale wash five pixels wide reads as a
 * line. A slightly darker rim on both sides of the band keeps the width visible
 * at any zoom, without moving its edges.
 */
const PASS_COLOURS: Record<CutOperation, { band: string; edge: string; line: string; chip: string }> = {
  engrave: {
    band: 'rgba(191, 128, 58, 0.45)',
    edge: 'rgba(146, 92, 32, 0.55)',
    line: 'rgba(122, 74, 30, 0.85)',
    chip: '#bf803a',
  },
  inside: {
    band: 'rgba(66, 118, 178, 0.42)',
    edge: 'rgba(38, 78, 132, 0.55)',
    line: 'rgba(40, 78, 128, 0.85)',
    chip: '#4276b2',
  },
  outside: {
    band: 'rgba(66, 140, 96, 0.42)',
    edge: 'rgba(30, 92, 60, 0.55)',
    line: 'rgba(36, 96, 62, 0.85)',
    chip: '#428c60',
  },
}

const PASS_LABELS: Record<CutOperation, string> = {
  engrave: 'engrave',
  inside: 'inside',
  outside: 'outside',
}

export function initPreview(editor: Editor): PreviewHandle {
  const root = $('#preview')
  const canvas = $<HTMLCanvasElement>('#preview-canvas')
  const listEl = $('#bit-list')
  const bitName = $<HTMLInputElement>('#bit-name')
  const kindSelect = $<HTMLSelectElement>('#bit-kind')
  const diameterInput = $<HTMLInputElement>('#bit-diameter')
  const angleInput = $<HTMLInputElement>('#bit-angle')
  const radiusInput = $<HTMLInputElement>('#bit-radius')
  const angleRow = $('#bit-angle-row')
  const radiusRow = $('#bit-radius-row')
  const saveBtn = $<HTMLButtonElement>('#bit-save')
  const removeBtn = $<HTMLButtonElement>('#bit-remove')
  const passSelect = $<HTMLSelectElement>('#preview-pass')
  const passRows = $('#pass-bits')
  const jpgBtn = $<HTMLButtonElement>('#preview-jpg')
  const depthRow = $('#preview-depth-row')
  const depthSlider = $<HTMLInputElement>('#preview-depth')
  const depthReadout = $('#preview-depth-value')
  const statusEl = $('#preview-status')
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('#preview-tabs button')]

  let bit: BitProfile = BUILT_IN_BITS.find((b) => b.kind === 'v') ?? BUILT_IN_BITS[0]
  let saved: BitProfile[] = []
  let passChoice: PassChoice = 'engrave'
  /** The pass a click on a bit tile assigns to, and what the form is editing. */
  let targetPass: CutOperation = 'engrave'
  let view: View = 'plan'
  let removeArmed = false
  /** How the board is turned in the 3D view: straight down until you drag it. */
  let reliefView: ReliefView = { ...DEFAULT_VIEW }
  /** How much taller than life the relief is drawn. 1 is true scale. */
  let zScale = 1
  let dragging = false
  /** The exaggeration slider is being dragged: draw coarsely until it is let go. */
  let sliding = false
  let dragFrom: { x: number; y: number } | null = null
  let frame = 0

  for (const kind of BIT_KINDS) {
    const option = document.createElement('option')
    option.value = kind.id
    option.textContent = kind.label
    kindSelect.appendChild(option)
  }
  const jobOption = document.createElement('option')
  jobOption.value = 'job'
  passSelect.appendChild(jobOption)
  for (const operation of OPERATION_ORDER) {
    const option = document.createElement('option')
    option.value = operation
    option.textContent = PASS_LABELS[operation]
    passSelect.appendChild(option)
  }

  const allBits = (): BitProfile[] => [...BUILT_IN_BITS, ...saved]
  /** The depth in the file. */
  const depthOf = (operation: CutOperation): number => editor.doc.layers[operation] ?? 0
  /** The depth the board allows: a pass never cuts deeper than the stock. */
  const cutDepth = (operation: CutOperation): number =>
    effectiveCutDepth(depthOf(operation), editor.doc.thickness)
  /** True when a pass is commanded deeper than the board is thick. */
  const cutsThrough = (operation: CutOperation): boolean =>
    editor.doc.thickness > 0 && depthOf(operation) > editor.doc.thickness + 1e-9

  /* ---------------------------------------------------------------- *
   * The job: which pass is showing, and what cuts it
   * ---------------------------------------------------------------- */

  /** The cutter for a pass: the one saved with the drawing, else a sensible default. */
  function bitFor(operation: CutOperation): BitProfile {
    const id = editor.cutBit(operation)
    const assigned = id ? allBits().find((candidate) => candidate.id === id) : undefined
    if (assigned) return assigned

    // An unassigned pass takes the cutter that would actually do the job: a V for
    // engraving, an endmill for a profile. "Last one used" would be wrong here —
    // picking an endmill for the outline must not change what engraves the text.
    return (
      allBits().find((candidate) => candidate.id === DEFAULT_BIT_IDS[operation]) ?? BUILT_IN_BITS[0]
    )
  }

  /** The passes on screen: the one asked for, or every pass with something in it. */
  function activePasses(): CutOperation[] {
    return passChoice === 'job' ? [...OPERATION_ORDER] : [passChoice]
  }

  /** Every contour of the drawing, grouped by the operation that cuts it. */
  function polylinesByPass(): Record<CutOperation, Vec[][]> {
    const out: Record<CutOperation, Vec[][]> = { outside: [], inside: [], engrave: [] }
    // The outline stops at each holding tab, exactly as the exported path does,
    // so the preview shows the bridges instead of promising a clean edge.
    const spans = tabSpans(editor.doc, editor.doc.tabs, editor.doc.layers)

    for (const entry of layeredContours(editor.doc, editor.doc.layers)) {
      if (entry.operation === 'outside' && spans.size > 0) {
        const runs = contourRuns(editor.doc, entry.contour, spans)
        if (runs.length > 0) out.outside.push(...runs)
        continue
      }
      const line = contourPolyline(editor.doc, entry.contour)
      if (line.length > 0) out[entry.operation].push(line)
    }
    return out
  }

  function previewBounds(): Box | null {
    const frame = editor.doc.frame
    const geometry = docBounds(editor.doc)
    if (frame) {
      const box = {
        minX: frame.x,
        minY: frame.y,
        maxX: frame.x + frame.width,
        maxY: frame.y + frame.height,
      }
      if (!geometry) return box
      return {
        minX: Math.min(box.minX, geometry.minX),
        minY: Math.min(box.minY, geometry.minY),
        maxX: Math.max(box.maxX, geometry.maxX),
        maxY: Math.max(box.maxY, geometry.maxY),
      }
    }
    return geometry
  }

  /* ---------------------------------------------------------------- *
   * Drawing
   * ---------------------------------------------------------------- */

  /** Canvas backing store at device resolution; returns the context and CSS size. */
  function prepare(): { ctx: CanvasRenderingContext2D; width: number; height: number } | null {
    const rect = canvas.getBoundingClientRect()
    const width = Math.max(1, Math.round(rect.width))
    const height = Math.max(1, Math.round(rect.height))
    const dpr = Math.min(3, window.devicePixelRatio || 1)

    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
    }

    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    return { ctx, width, height }
  }

  /**
   * What to say when the view has nothing to draw.
   *
   * "Draw something first" was a lie half the time: an imported DXF is all
   * profile, so the engrave pass it opened on was empty while the drawing was
   * sitting one dropdown away. The message now says where the geometry is.
   */
  function emptyMessage(lines: Record<CutOperation, Vec[][]>, job: boolean): string {
    if (job) return 'nothing to preview — draw something first'
    const current = passChoice as CutOperation
    const elsewhere = OPERATION_ORDER.filter(
      (operation) => operation !== current && lines[operation].length > 0,
    )
    if (elsewhere.length === 0) return `nothing on the ${PASS_LABELS[current]} pass to preview — draw something first`
    const names = elsewhere.map((operation) => PASS_LABELS[operation]).join(' and ')
    return `nothing on the ${PASS_LABELS[current]} pass — the drawing is on ${names} · pick it in the pass box`
  }

  /**
   * The pass to open on: the one that was showing last, unless it is empty.
   *
   * A drawing that is all outline — which an imported DXF always is — opens on
   * the outside pass rather than on an empty engrave view.
   */
  function openingPass(): PassChoice {
    if (passChoice === 'job') return passChoice
    const lines = polylinesByPass()
    if (lines[passChoice].length > 0) return passChoice
    const filled = OPERATION_ORDER.filter((operation) => lines[operation].length > 0)
    return filled.length > 0 ? filled[filled.length - 1] : passChoice
  }

  function drawEmpty(ctx: CanvasRenderingContext2D, width: number, height: number, message: string): void {
    ctx.fillStyle = '#fbfbf8'
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = '#6b6f7a'
    ctx.font = '13px "Inter", system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(message, width / 2, height / 2)
  }

  /** Fit the drawing into the canvas, with a margin, and return the transform. */
  function fit(
    box: Box,
    width: number,
    height: number,
  ): { px: (x: number) => number; py: (y: number) => number; scale: number } {
    const margin = 24
    const spanX = Math.max(1e-6, box.maxX - box.minX)
    const spanY = Math.max(1e-6, box.maxY - box.minY)
    const scale = Math.min((width - margin * 2) / spanX, (height - margin * 2) / spanY)
    const ox = (width - spanX * scale) / 2
    const oy = (height - spanY * scale) / 2
    return {
      px: (x: number) => ox + (x - box.minX) * scale,
      py: (y: number) => height - oy - (y - box.minY) * scale,
      scale,
    }
  }

  function strokePaths(
    ctx: CanvasRenderingContext2D,
    lines: Vec[][],
    toPx: (p: Vec) => { x: number; y: number },
  ): void {
    ctx.beginPath()
    for (const line of lines) {
      if (line.length === 0) continue
      const first = toPx(line[0])
      ctx.moveTo(first.x, first.y)
      for (let i = 1; i < line.length; i++) {
        const p = toPx(line[i])
        ctx.lineTo(p.x, p.y)
      }
    }
    ctx.stroke()
  }

  /** The little key that says which colour is which pass, in whole-job mode. */
  function drawLegend(ctx: CanvasRenderingContext2D, passes: CutOperation[], height: number): void {
    ctx.save()
    ctx.font = '11.5px "Inter", system-ui, sans-serif'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    const entries = passes.map((operation) => ({
      label: `${PASS_LABELS[operation]} ${formatLengthWithUnit(depthOf(operation), editor.unit)}`,
      chip: PASS_COLOURS[operation].chip,
    }))
    const rowHeight = 16
    const boxWidth = Math.max(...entries.map((entry) => ctx.measureText(entry.label).width)) + 34
    const boxHeight = entries.length * rowHeight + 10
    const x = 12
    const y = height - boxHeight - 12
    ctx.fillStyle = 'rgba(251, 251, 248, 0.92)'
    ctx.strokeStyle = 'rgba(120, 126, 140, 0.35)'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.rect(x, y, boxWidth, boxHeight)
    ctx.fill()
    ctx.stroke()
    entries.forEach((entry, i) => {
      const cy = y + 5 + rowHeight * i + rowHeight / 2
      ctx.fillStyle = entry.chip
      ctx.beginPath()
      ctx.arc(x + 12, cy, 4, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = '#4a4f5c'
      ctx.fillText(entry.label, x + 23, cy)
    })
    ctx.restore()
  }

  function drawPlan(): void {
    const prepared = prepare()
    if (!prepared) return
    const { ctx, width, height } = prepared
    const lines = polylinesByPass()
    const box = previewBounds()
    const passes = activePasses().filter((operation) => lines[operation].length > 0)
    const job = passChoice === 'job'

    if (!box || passes.length === 0) {
      drawEmpty(ctx, width, height, emptyMessage(lines, job))
      return
    }

    ctx.fillStyle = '#fbfbf8'
    ctx.fillRect(0, 0, width, height)

    const { px, py, scale } = fit(box, width, height)
    const toPx = (p: Vec) => ({ x: px(p.x), y: py(p.y) })

    const frame = editor.doc.frame
    if (frame) {
      ctx.save()
      ctx.setLineDash([4, 4])
      ctx.strokeStyle = 'rgba(59, 111, 212, 0.5)'
      ctx.lineWidth = 1
      ctx.strokeRect(px(frame.x), py(frame.y + frame.height), frame.width * scale, frame.height * scale)
      ctx.restore()
    }

    ctx.lineJoin = 'round'
    // Butt caps, so a band stops dead at a tab instead of bulging past it: the
    // gap in the picture has to be the gap in the file.
    ctx.lineCap = 'butt'
    for (const operation of passes) {
      const depth = cutDepth(operation)
      const colours = PASS_COLOURS[operation]

      if (depth > 0) {
        // The band is the width of the cut at this depth: that is the whole point
        // of the view, so it is drawn under the centre line rather than over it.
        // Never narrower than a hairline, and rimmed, so a small bit on a large
        // board still reads as a cut rather than a drawn line.
        const bandWidth = Math.max(1.2, widthAtDepth(bitFor(operation), depth) * scale)
        ctx.strokeStyle = colours.edge
        ctx.lineWidth = bandWidth + 1.6
        strokePaths(ctx, lines[operation], toPx)
        ctx.strokeStyle = colours.band
        ctx.lineWidth = bandWidth
        strokePaths(ctx, lines[operation], toPx)
      }

      ctx.strokeStyle = colours.line
      ctx.lineWidth = 1
      strokePaths(ctx, lines[operation], toPx)
    }

    if (passes.every((operation) => depthOf(operation) <= 0)) {
      ctx.fillStyle = '#6b6f7a'
      ctx.font = '12px "Inter", system-ui, sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText('every pass here is 0 mm deep — no material removed', width / 2, height - 14)
      return
    }

    if (job) drawLegend(ctx, passes, height)
  }

  function drawSolid(): void {
    const prepared = prepare()
    if (!prepared) return
    const { ctx, width, height } = prepared
    const lines = polylinesByPass()
    const box = previewBounds()
    const job = passChoice === 'job'
    const passes = activePasses().filter(
      (operation) => lines[operation].length > 0 && cutDepth(operation) > 0,
    )

    if (!box || passes.length === 0) {
      drawEmpty(ctx, width, height, emptyMessage(lines, job))
      return
    }

    // Each pass is carved with its own bit at its own depth, then the passes are
    // one surface: this is the board after the whole job, not one operation of it.
    const fields = passes.map((operation) =>
      buildHeightField({
        polylines: lines[operation],
        bounds: box,
        bit: bitFor(operation),
        depth: cutDepth(operation),
        resolution: 520,
        padding: 2,
      }),
    )
    const field = mergeHeightFields(fields)
    if (!field) return

    const depth = Math.max(...passes.map((operation) => cutDepth(operation)))

    // While the board is being turned, draw fewer pixels and let the browser
    // stretch them: the view keeps up with the mouse, and lands full quality when
    // it is released. The exaggeration slider counts as turning for the same
    // reason — it redraws the same field at a new height.
    const quality = dragging || sliding ? 0.6 : 1
    const outW = Math.max(160, Math.round(width * quality))
    const outH = Math.max(140, Math.round(height * quality))

    const image = renderRelief(field, shadeField(field, depth, zScale), {
      view: reliefView,
      width: outW,
      height: outH,
      maxDepth: depth,
      margin: Math.round(10 * quality),
      zScale,
      thickness: editor.doc.thickness,
    })

    const off = document.createElement('canvas')
    off.width = image.width
    off.height = image.height
    off.getContext('2d')?.putImageData(new ImageData(image.pixels, image.width, image.height), 0, 0)

    ctx.fillStyle = '#fbfbf8'
    ctx.fillRect(0, 0, width, height)
    ctx.imageSmoothingEnabled = true
    ctx.drawImage(off, 0, 0, width, height)
  }

  function draw(): void {
    // Depth labels follow the drawing's unit, which can change between openings.
    renderPasses()
    renderPassBits()
    renderBits()

    if (view === 'plan') drawPlan()
    else drawSolid()

    const parts: string[] = []
    if (passChoice === 'job') {
      parts.push('whole job')
      for (const operation of OPERATION_ORDER) {
        parts.push(`${PASS_LABELS[operation]} ${formatLengthWithUnit(depthOf(operation), editor.unit)}`)
      }
    } else {
      const depth = depthOf(passChoice)
      const wide = widthAtDepth(bitFor(passChoice), depth)
      parts.push(describeBit(bitFor(passChoice)), `${PASS_LABELS[passChoice]} ${formatLengthWithUnit(depth, editor.unit)}`)
      if (depth > 0) parts.push(`${formatLengthWithUnit(wide, editor.unit)} wide`)
    }
    // The outline is not a clean loop once tabs are on it, and that is the point.
    const tabCount = Math.max(0, Math.round(editor.doc.tabs.count)) + placedTabs(editor.doc.tabs).length
    if (tabCount > 0 && activePasses().includes('outside')) {
      parts.push(`${tabCount} tab${tabCount === 1 ? '' : 's'}`)
    }

    // A pass the board cannot take is worth saying in the same breath as its
    // depth: the picture stops at the stock, the file still says 25 mm.
    const deep = activePasses().filter(cutsThrough)
    if (deep.length > 0) {
      parts.push(`stops at the ${formatLengthWithUnit(editor.doc.thickness, editor.unit)} stock`)
    }

    if (view === 'solid') {
      // Said out loud whenever it is not true scale, so a screenshot of the window
      // cannot be read as a claim about how deep the cut actually is.
      if (zScale !== 1) parts.push(`depth ${exaggerationLabel()}`)
      const tilt = Math.round((reliefView.pitch * 180) / Math.PI)
      const turn = Math.round((((reliefView.yaw * 180) / Math.PI) % 360 + 360) % 360)
      parts.push(tilt === 0 && turn === 0 ? 'drag to tilt' : `${tilt}° from above, turned ${turn}°`)
    }
    statusEl.textContent = parts.join(' · ')

    for (const tab of tabs) tab.classList.toggle('active', tab.dataset.view === view)
    syncDepthRow()
  }

  /* ---------------------------------------------------------------- *
   * Bits
   * ---------------------------------------------------------------- */

  function renderBits(): void {
    listEl.replaceChildren()

    for (const candidate of allBits()) {
      const tile = document.createElement('button')
      tile.type = 'button'
      tile.className = 'bit-tile'
      tile.dataset.id = candidate.id
      tile.classList.toggle('active', candidate.id === bitFor(targetPass).id)
      tile.classList.toggle('mine', !isBuiltInBit(candidate.id))
      tile.title = `${candidate.name} — ${describeBit(candidate)}`
      tile.innerHTML = bitSectionSvg(candidate)

      const label = document.createElement('span')
      label.className = 'bit-name'
      label.textContent = candidate.name
      tile.appendChild(label)

      tile.addEventListener('click', () => {
        bit = candidate
        removeArmed = false
        // A tile assigns the bit to the pass the panel is pointing at: that is how
        // a V-bit ends up on the engraving and an endmill on the outline.
        editor.setCutBit(targetPass, candidate.id)
        // The form starts from the bit you are looking at, so a custom cutter is
        // an edit of a known one rather than a set of numbers to remember.
        writeForm(candidate)
        draw()
      })

      listEl.appendChild(tile)
    }

    removeBtn.disabled = isBuiltInBit(bit.id)
    removeBtn.textContent = removeArmed ? 'Remove?' : 'Remove bit'
    removeBtn.classList.toggle('danger', removeArmed)
  }

  /**
   * One row per pass: the cutter it uses and how deep it goes. Clicking a row
   * points the tile list and the bit form at that pass, so the panel reads as
   * "these are my three cuts" rather than "here is one bit".
   */
  function renderPassBits(): void {
    passRows.replaceChildren()

    for (const operation of OPERATION_ORDER) {
      const row = document.createElement('button')
      row.type = 'button'
      row.className = 'pass-row'
      row.dataset.pass = operation
      row.classList.toggle('active', operation === targetPass)
      row.title = `the bit that cuts the ${PASS_LABELS[operation]} pass`

      const name = document.createElement('span')
      name.className = 'pass-row-name'
      name.textContent = PASS_LABELS[operation]

      const cutter = document.createElement('span')
      cutter.className = 'pass-row-bit'
      cutter.textContent = bitFor(operation).name

      const depth = document.createElement('span')
      depth.className = 'pass-row-depth'
      depth.textContent = formatLengthWithUnit(depthOf(operation), editor.unit)

      row.append(name, cutter, depth)
      row.addEventListener('click', () => {
        targetPass = operation
        bit = bitFor(operation)
        removeArmed = false
        writeForm(bit)
        draw()
      })

      passRows.appendChild(row)
    }
  }

  function formBit(): BitProfile | null {
    const kind = (kindSelect.value as BitKind) ?? 'flat'
    const diameter = parseField(diameterInput.value, editor.unit)
    if (!Number.isFinite(diameter) || diameter <= 0) return null

    const candidate: BitProfile = {
      id: newId(),
      name: bitName.value.trim() || 'my bit',
      kind,
      diameter,
    }

    if (kind === 'v') {
      const angle = Number(angleInput.value)
      if (!Number.isFinite(angle) || angle < 5 || angle > 175) return null
      candidate.angle = angle
    }
    if (kind === 'bull') {
      const corner = parseField(radiusInput.value, editor.unit)
      if (!Number.isFinite(corner) || corner < 0 || corner >= diameter / 2) return null
      candidate.radius = corner
    }

    return candidate
  }

  function writeForm(next: BitProfile): void {
    kindSelect.value = next.kind
    bitName.value = next.name
    diameterInput.value = formatField(next.diameter, editor.unit)
    if (next.angle !== undefined) angleInput.value = String(Number(next.angle.toFixed(2)))
    if (next.radius !== undefined) radiusInput.value = formatField(next.radius, editor.unit)
    syncFormRows()
  }

  function syncFormRows(): void {
    const kind = kindSelect.value
    angleRow.hidden = kind !== 'v'
    radiusRow.hidden = kind !== 'bull'
    diameterInput.closest('label')?.classList.toggle('unitless', false)
  }

  /** Pick up bits saved since the dialog last opened, and the one used last. */
  async function load(): Promise<void> {
    try {
      saved = await listBits()
    } catch {
      saved = []
    }

    // The form opens on the bit that cuts the pass being looked at.
    if (passChoice !== 'job') targetPass = passChoice
    bit = bitFor(targetPass)
    writeForm(bit)
  }

  /* ---------------------------------------------------------------- *
   * Showing the dialog
   * ---------------------------------------------------------------- */

  function renderPasses(): void {
    jobOption.textContent = 'whole job'
    for (const option of passSelect.querySelectorAll('option')) {
      if (option.value === 'job') continue
      const operation = option.value as CutOperation
      const depth = depthOf(operation)
      option.textContent = `${PASS_LABELS[operation]} · ${formatLengthWithUnit(depth, editor.unit)}`
    }
    passSelect.value = passChoice
  }

  function show(): void {
    root.hidden = false
    removeArmed = false
    // Open on a pass that has something in it; the pass selector can still be
    // moved to an empty one, and then says where the geometry went.
    passChoice = openingPass()
    if (passChoice !== 'job') targetPass = passChoice
    // The bit form takes its lengths in whichever unit the drawing is using;
    // the angle is degrees either way.
    for (const label of root.querySelectorAll<HTMLElement>('[data-length-unit]')) {
      label.textContent = editor.unit
    }
    const angleUnit = root.querySelector<HTMLElement>('#bit-angle-row .unit')
    if (angleUnit) angleUnit.textContent = 'deg'
    renderPasses()
    void load().then(() => {
      renderPasses()
      draw()
    })
    draw()
  }

  function hide(): void {
    root.hidden = true
    removeArmed = false
  }

  function repaint(): void {
    if (!root.hidden) draw()
  }

  /* ---------------------------------------------------------------- *
   * Wiring
   * ---------------------------------------------------------------- */

  /** `×4`, or `×2.5`: the slider moves in halves, so no decimals hide in it. */
  function exaggerationLabel(): string {
    return `×${Number.isInteger(zScale) ? zScale : zScale.toFixed(1)}`
  }

  /** The slider only means something on a turned view, so it appears with one. */
  function syncDepthRow(): void {
    depthRow.hidden = view !== 'solid'
    if (depthRow.hidden) return
    depthSlider.value = String(zScale)
    depthReadout.textContent = exaggerationLabel()
    depthReadout.classList.toggle('muted', zScale === 1)
  }

  /**
   * The picture to show a customer: whatever is on screen now, at the canvas's own
   * resolution, as a JPEG they can open on any machine.
   */
  function saveJpeg(): void {
    // A drag or a slider in flight draws coarsely, so land a full picture first.
    dragging = false
    sliding = false
    draw()

    const stem =
      (editor.doc.name || 'drawing')
        .replace(/[^\w.-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'drawing'
    const label = passChoice === 'job' ? 'job' : PASS_LABELS[passChoice]
    const file = `${stem}-${view === 'solid' ? '3d' : 'plan'}-${label}.jpg`

    canvas.toBlob(
      (blob) => {
        if (!blob) {
          editor.statusMessage = 'that image could not be written'
          editor.emit()
          return
        }
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = file
        document.body.appendChild(link)
        link.click()
        link.remove()
        // The browser needs the URL alive until the download has started.
        setTimeout(() => URL.revokeObjectURL(url), 4000)
        editor.statusMessage = `wrote ${file} · ${Math.round(blob.size / 1024)} kB`
        editor.emit()
      },
      'image/jpeg',
      0.92,
    )
  }

  /** Redraw on the next frame, so a drag asks for one picture per frame. */
  function scheduleDraw(): void {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      draw()
    })
  }

  canvas.addEventListener('pointerdown', (ev) => {
    if (view !== 'solid') return
    ev.preventDefault()
    dragging = true
    dragFrom = { x: ev.clientX, y: ev.clientY }
    canvas.setPointerCapture(ev.pointerId)
  })

  canvas.addEventListener('pointermove', (ev) => {
    if (!dragging || !dragFrom) return
    const dx = ev.clientX - dragFrom.x
    const dy = ev.clientY - dragFrom.y
    dragFrom = { x: ev.clientX, y: ev.clientY }

    reliefView = {
      yaw: reliefView.yaw + dx * 0.007,
      // Tipping past level would show the underside of the stock, which is not a
      // thing the drawing knows about.
      pitch: Math.min(1.35, Math.max(0, reliefView.pitch + dy * 0.005)),
    }
    scheduleDraw()
  })

  const endDrag = (): void => {
    if (!dragging) return
    dragging = false
    dragFrom = null
    draw()
  }

  canvas.addEventListener('pointerup', endDrag)
  canvas.addEventListener('pointercancel', endDrag)

  // Level and square again.
  canvas.addEventListener('dblclick', () => {
    reliefView = { ...DEFAULT_VIEW }
    draw()
  })

  $('#preview-close').addEventListener('click', hide)
  jpgBtn.addEventListener('click', saveJpeg)
  root.addEventListener('pointerdown', (ev) => {
    if (ev.target === root) hide()
  })

  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      const next = tab.dataset.view
      if (next !== 'plan' && next !== 'solid') return
      view = next
      draw()
    })
  }

  passSelect.addEventListener('change', () => {
    const next = passSelect.value
    if (next === 'job') {
      passChoice = 'job'
      draw()
      return
    }
    if (!OPERATION_ORDER.includes(next as CutOperation)) return
    passChoice = next as CutOperation
    // Picking a pass to look at is also picking the pass to assign a bit to.
    targetPass = passChoice
    bit = bitFor(targetPass)
    writeForm(bit)
    draw()
  })

  depthSlider.addEventListener('input', () => {
    zScale = readZScale(Number(depthSlider.value))
    sliding = true
    depthReadout.textContent = exaggerationLabel()
    depthReadout.classList.toggle('muted', zScale === 1)
    scheduleDraw()
  })

  // Letting go of the slider lands a full-quality picture.
  const settleDepth = (): void => {
    if (!sliding) return
    sliding = false
    draw()
  }
  depthSlider.addEventListener('change', settleDepth)
  depthSlider.addEventListener('pointerup', settleDepth)
  depthSlider.addEventListener('keyup', settleDepth)

  kindSelect.addEventListener('change', syncFormRows)

  saveBtn.addEventListener('click', () => {
    const candidate = formBit()
    if (!candidate) {
      editor.statusMessage = 'a bit needs a diameter, and a sensible angle or corner radius'
      editor.emit()
      return
    }

    void saveBit(candidate)
      .then(async () => {
        saved = await listBits()
        bit = candidate
        // A bit you have just made is the bit for the pass you were looking at.
        editor.setCutBit(targetPass, candidate.id)
        draw()
        editor.statusMessage = `saved the “${candidate.name}” bit for the ${PASS_LABELS[targetPass]} pass`
        editor.emit()
      })
      .catch(() => {
        editor.statusMessage = 'that bit could not be saved'
        editor.emit()
      })
  })

  removeBtn.addEventListener('click', () => {
    if (isBuiltInBit(bit.id)) return
    if (!removeArmed) {
      removeArmed = true
      removeBtn.textContent = 'Remove?'
      removeBtn.classList.add('danger')
      return
    }

    const name = bit.name
    const removedId = bit.id
    void removeBit(removedId)
      .then(async () => {
        saved = await listBits()
        // A pass that was using it goes back to the default cutter rather than
        // pointing at a bit that no longer exists.
        for (const operation of OPERATION_ORDER) {
          if (editor.cutBit(operation) === removedId) editor.setCutBit(operation, null)
        }
        bit = BUILT_IN_BITS[0]
        removeArmed = false
        writeForm(bit)
        draw()
        editor.statusMessage = `removed the “${name}” bit`
        editor.emit()
      })
      .catch(() => {
        editor.statusMessage = 'that bit could not be removed'
        editor.emit()
      })
  })

  window.addEventListener('resize', () => {
    if (!root.hidden) draw()
  })

  // Coming back to the window — from another app, or a closed lid — repaints from
  // the drawing as it stands, so the picture on screen is never the one from
  // before you left.
  window.addEventListener('focus', repaint)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) repaint()
  })

  document.addEventListener(
    'keydown',
    (ev) => {
      if (root.hidden) return

      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        hide()
        return
      }

      // As with the gallery: typing in the dialog must not reach the canvas.
      const target = ev.target as HTMLElement | null
      const typing =
        !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)
      if (typing || ev.key === 'Tab' || ev.key === 'Enter' || ev.key === ' ') return
      ev.stopPropagation()
    },
    true,
  )

  return { show, repaint }
}
