import './style.css'
import { Editor, type Tool } from './app/editor'
import { draw } from './app/render'
import {
  downloadPNG,
  downloadText,
  parseJSON,
  toDXF,
  toJSON,
  toSVG,
} from './geom/export'
import { edgeCount, nodeCount } from './geom/doc'
import { importGeometry } from './geom/import'
import { emptySelection, type Vec } from './geom/types'
import { recipeSvg, STAMPS, stampRecipe } from './geom/library'
import { initAbout } from './app/about'
import { initGallery } from './app/gallery-panel'
import { initPreview } from './app/preview'
import { newId as newShapeId, NO_STORAGE_MESSAGE, openDb } from './app/db'
import {
  isUserStamp,
  listShapes,
  removeShape,
  saveShape,
  shapeFromSelection,
  shapeIdOf,
  USER_PREFIX,
  type SavedShape,
} from './app/shapes'
import { formatField, formatLength, parseField, type Unit } from './app/units'
import type { AlignMode } from './geom/doc'
import { describeCheck } from './geom/validate'
import { describeAge, hasContent, readAutosave, writeAutosave } from './app/autosave'

const $ = <T extends HTMLElement>(selector: string): T => {
  const el = document.querySelector<T>(selector)
  if (!el) throw new Error(`Missing element: ${selector}`)
  return el
}

/**
 * Set once the preview window exists. Every refresh calls it, and it does nothing
 * while the window is shut, so a cut preview can never sit there showing the
 * drawing as it was a few edits ago — a layer depth typed behind it, or a bit
 * reassigned, is in the picture the moment the drawing changes.
 */
let repaintPreview: (() => void) | null = null

const canvas = $<HTMLCanvasElement>('#canvas')
const editor = new Editor(canvas)

// Which build this is: the same stamp the quick-start sheet is printed with, so a
// sheet on the wall can be matched against the copy on the stick. Guarded because
// a dev server started before the config changed has no constant to hand over, and
// a missing label is not worth breaking the app for.
const buildStamp = document.querySelector('#build-stamp')
if (buildStamp) {
  buildStamp.textContent = typeof __BUILD_STAMP__ === 'string' ? __BUILD_STAMP__ : 'dev build'
}

/* ------------------------------------------------------------------ *
 * Units
 * ------------------------------------------------------------------ */

const UNIT_KEY = 'shapesmith:units'
let unit: Unit = localStorage.getItem(UNIT_KEY) === 'in' ? 'in' : 'mm'

/** Whether the reference image keeps its proportions while being sized. */
const IMAGE_LOCK_KEY = 'shapesmith:image-lock'
let imageLocked = localStorage.getItem(IMAGE_LOCK_KEY) !== '0'
editor.unit = unit

const unitSelect = $<HTMLSelectElement>('#units')

const docNameInput = $<HTMLInputElement>('#doc-name')
const boardW = $<HTMLInputElement>('#board-w')
const boardH = $<HTMLInputElement>('#board-h')
const boardEl = $('#board')
const gapInput = $<HTMLInputElement>('#gap')
const imageFile = $<HTMLInputElement>('#image-file')
const imageLoad = $<HTMLButtonElement>('#image-load')
const imageClear = $<HTMLButtonElement>('#image-clear')
const imageControls = $('#image-controls')
const imageWidth = $<HTMLInputElement>('#image-width')
const imageHeight = $<HTMLInputElement>('#image-height')
const imageLockEl = $<HTMLInputElement>('#image-lock')
const imageOpacity = $<HTMLInputElement>('#image-opacity')
const imageVisible = $<HTMLInputElement>('#image-visible')
const imageCentre = $<HTMLButtonElement>('#image-centre')
const traceMode = $<HTMLSelectElement>('#trace-mode')
const traceDetail = $<HTMLInputElement>('#trace-detail')
const traceArcs = $<HTMLInputElement>('#trace-arcs')
const traceInvert = $<HTMLInputElement>('#trace-invert')
const traceRun = $<HTMLButtonElement>('#trace-run')
const dxInput = $<HTMLInputElement>('#dx')
const dyInput = $<HTMLInputElement>('#dy')
const atX = $<HTMLInputElement>('#at-x')
const atY = $<HTMLInputElement>('#at-y')
const sizeW = $<HTMLInputElement>('#size-w')
const sizeH = $<HTMLInputElement>('#size-h')
const sizeEven = $<HTMLInputElement>('#size-even')
const lineLength = $<HTMLInputElement>('#line-length')
const lineAngle = $<HTMLInputElement>('#line-angle')
const stampWidth = $<HTMLInputElement>('#stamp-width')
const alignMode = $<HTMLSelectElement>('#align-mode')
const spreadGap = $<HTMLInputElement>('#spread-gap')
const nestMargin = $<HTMLInputElement>('#nest-margin')
const snapInput = $<HTMLInputElement>('#grid-snap')
const kerfDiameter = $<HTMLInputElement>('#kerf-diameter')
const kerfMode = $<HTMLSelectElement>('#kerf-mode')
const reliefMode = $<HTMLSelectElement>('#relief-mode')
const kerfSummary = $('#kerf-summary')
const layerOutside = $<HTMLInputElement>('#layer-outside')
const layerInside = $<HTMLInputElement>('#layer-inside')
const layerEngrave = $<HTMLInputElement>('#layer-engrave')
const stockField = $<HTMLInputElement>('#stock-thickness')
const tabCount = $<HTMLInputElement>('#tab-count')
const tabWidth = $<HTMLInputElement>('#tab-width')
const stockNote = $('#stock-note')
const layerSummary = $('#layer-summary')
const checkSummary = $('#check-summary')
const checkFix = $<HTMLButtonElement>('#check-fix')
const turnAngle = $<HTMLInputElement>('#turn-angle')
const textValue = $<HTMLInputElement>('#text-value')
const textSize = $<HTMLInputElement>('#text-size')
const textSizeUnit = $('#text-size-unit')
const textSpace = $<HTMLInputElement>('#text-space')
const textSpaceUnit = $('#text-space-unit')
const fileInput = $<HTMLInputElement>('#file')
const coordsEl = $('#coords')
const zoomEl = $('#zoom')
const countsEl = $('#counts')
const selectionEl = $('#selection')
const messageEl = $('#message')
const hintEl = $('#hint')

/* ------------------------------------------------------------------ *
 * Shape palette
 * ------------------------------------------------------------------ */

type AnyRecipe = { points: Vec[]; edges: { a: number; b: number; bulge: number }[] }

/** A small square drawing of any recipe, sized to fit the palette tile. */
const glyphFor = (recipe: AnyRecipe): string => recipeSvg(recipe)

const palette = $('#palette')
const shapeName = $<HTMLInputElement>('#shape-name')
const shapeRemove = $<HTMLButtonElement>('#shape-remove')
let myShapes: SavedShape[] = []
let removeArmed = false

editor.shapeLookup = (id) => myShapes.find((shape) => shape.id === id) ?? null

function renderPalette(): void {
  palette.replaceChildren()

  for (const stamp of STAMPS) {
    const btn = document.createElement('button')
    btn.dataset.stamp = stamp.id
    btn.title = `${stamp.label} — ${stamp.hint}`
    btn.innerHTML = glyphFor(stampRecipe(stamp.id, { x: 0, y: 0 }, 20))
    btn.addEventListener('click', () => {
      editor.setStamp(stamp.id, stamp.label.toLowerCase())
      removeArmed = false
      refresh()
    })
    palette.appendChild(btn)
  }

  for (const shape of myShapes) {
    const id = USER_PREFIX + shape.id
    const btn = document.createElement('button')
    btn.dataset.stamp = id
    btn.className = 'mine'
    btn.title = `${shape.name} — your shape, ${formatLength(shape.width, unit)} × ${formatLength(shape.height, unit)} ${unit}`
    btn.innerHTML = glyphFor(shape)
    btn.addEventListener('click', () => {
      editor.setStamp(id, shape.name)
      removeArmed = false
      refresh()
    })
    palette.appendChild(btn)
  }
}

function setShapeRemoveLabel(): void {
  const mine = isUserStamp(editor.stampId) && editor.tool === 'stamp'
  shapeRemove.hidden = !mine
  shapeRemove.textContent = removeArmed ? 'Remove?' : 'Remove this shape'
  shapeRemove.classList.toggle('danger', removeArmed)
}

async function saveSelectionAsShape(): Promise<void> {
  if (editor.sel.nodes.size === 0 && editor.sel.edges.size === 0) {
    editor.statusMessage = 'select the shapes you want to keep, then save'
    editor.emit()
    return
  }

  const name = shapeName.value.trim() || `${editor.doc.name} shape`
  const shape = shapeFromSelection(editor.doc, editor.sel, name, newShapeId())
  if (!shape) {
    editor.statusMessage = 'that selection has no points to save'
    editor.emit()
    return
  }

  try {
    await saveShape(shape)
    myShapes = await listShapes()
  } catch (error) {
    editor.statusMessage = error instanceof Error ? error.message : 'the shape could not be saved'
    editor.emit()
    return
  }

  shapeName.value = ''
  removeArmed = false
  renderPalette()
  // Select it, so the next click on the canvas drops a copy.
  editor.setStamp(USER_PREFIX + shape.id, shape.name)
  editor.statusMessage = `saved “${shape.name}” to the shape library`
  editor.emit()
  refresh()
}

async function removeActiveShape(): Promise<void> {
  if (!isUserStamp(editor.stampId)) return
  if (!removeArmed) {
    removeArmed = true
    setShapeRemoveLabel()
    return
  }

  const id = shapeIdOf(editor.stampId)
  const shape = myShapes.find((s) => s.id === id)
  try {
    await removeShape(id)
    myShapes = await listShapes()
  } catch {
    editor.statusMessage = 'that shape could not be removed'
    editor.emit()
    return
  }

  removeArmed = false
  editor.setTool('select')
  renderPalette()
  editor.statusMessage = `removed “${shape?.name ?? 'shape'}” from the library`
  editor.emit()
  refresh()
}

async function reloadShapes(): Promise<void> {
  try {
    myShapes = await listShapes()
  } catch {
    // Keep whatever the palette already shows.
  }
  renderPalette()
  refresh()
}

void reloadShapes()

/* ------------------------------------------------------------------ *
 * Tools
 * ------------------------------------------------------------------ */

const toolButtons = [...document.querySelectorAll<HTMLButtonElement>('#tools button')]
for (const btn of toolButtons) {
  btn.addEventListener('click', () => {
    const tool = (btn.dataset.tool ?? 'select') as Tool
    // Pressing Rotate while it is already the tool turns the selection another
    // step, so the button itself works as a rotate handle once it is live.
    if (tool === 'rotate' && editor.tool === 'rotate') {
      editor.rotateSelected()
      refresh()
      return
    }
    editor.setTool(tool)
    refresh()
  })
}

/* ------------------------------------------------------------------ *
 * Commands
 * ------------------------------------------------------------------ */

function safeName(): string {
  const base = editor.doc.name.trim().replace(/[^\w\-. ]+/g, '_') || 'drawing'
  return base
}

function exportImage(): void {
  const savedSel = editor.sel
  const savedPending = editor.pending
  editor.sel = emptySelection()
  editor.pending = null
  const ctx = canvas.getContext('2d')
  // Traced drawing only: no selection, no reference photograph, no crossing
  // marks — an image of the design should not carry the working overlay.
  if (ctx) draw(ctx, editor, editor.view, { underlay: false, checks: false })
  downloadPNG(canvas, `${safeName()}.png`)
  editor.sel = savedSel
  editor.pending = savedPending
  editor.emit()
}

/**
 * Decode, downscale and flatten a reference image. Photos go in as JPEG so the
 * project file stays small enough to keep the image inside the drawing.
 */
const MAX_IMAGE_PX = 1400

async function loadReference(file: File): Promise<void> {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () => reject(new Error('decode failed'))
      el.src = url
    })

    const scale = Math.min(1, MAX_IMAGE_PX / Math.max(img.naturalWidth, img.naturalHeight))
    const w = Math.max(1, Math.round(img.naturalWidth * scale))
    const h = Math.max(1, Math.round(img.naturalHeight * scale))

    const off = document.createElement('canvas')
    off.width = w
    off.height = h
    const ctx = off.getContext('2d')
    if (!ctx) throw new Error('no 2d context')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(img, 0, 0, w, h)

    editor.setImage(off.toDataURL('image/jpeg', 0.86), w / h)
  } catch {
    editor.statusMessage = 'That image could not be read'
    editor.emit()
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Length fields that hold a millimetre value the user types in their unit. */
const lengthFields = [
  { el: gapInput, step: { mm: 1, in: 1 / 16 } },
  { el: dxInput, step: { mm: 1, in: 1 / 16 } },
  { el: dyInput, step: { mm: 1, in: 1 / 16 } },
  { el: atX, step: { mm: 1, in: 1 / 16 } },
  { el: atY, step: { mm: 1, in: 1 / 16 } },
  { el: sizeW, step: { mm: 1, in: 1 / 16 } },
  { el: sizeH, step: { mm: 1, in: 1 / 16 } },
  { el: lineLength, step: { mm: 1, in: 1 / 16 } },
  { el: stampWidth, step: { mm: 5, in: 1 / 4 } },
  { el: spreadGap, step: { mm: 1, in: 1 / 16 } },
  { el: nestMargin, step: { mm: 1, in: 1 / 16 } },
  { el: kerfDiameter, step: { mm: 1, in: 1 / 16 } },
  { el: layerOutside, step: { mm: 1, in: 1 / 16 } },
  { el: layerInside, step: { mm: 1, in: 1 / 16 } },
  { el: layerEngrave, step: { mm: 1, in: 1 / 16 } },
  { el: stockField, step: { mm: 1, in: 1 / 16 } },
  { el: tabWidth, step: { mm: 1, in: 1 / 16 } },
  { el: textSpace, step: { mm: 1, in: 1 / 16 } },
  { el: imageWidth, step: { mm: 10, in: 1 / 2 } },
  { el: imageHeight, step: { mm: 10, in: 1 / 2 } },
  { el: boardW, step: { mm: 10, in: 1 / 2 } },
  { el: boardH, step: { mm: 10, in: 1 / 2 } },
]

const readLength = (el: HTMLInputElement): number => parseField(el.value, unit)

/**
 * A typed length commits, whether or not the browser likes the number.
 *
 * A box that steps by 10 is not happy with 305, and a number input whose value
 * fails its own step grid does not fire `change` at all — not on Enter, not on
 * clicking away. The size was typed and silently thrown away, which read as "the
 * box does nothing". A valid value still takes the browser's own path, so nothing
 * is committed twice.
 */
/** Commits a value the browser would not; returns false when it kept its own. */
const commitTyped = (el: HTMLInputElement): boolean => {
  if (el.validity.valid) return false
  el.dispatchEvent(new Event('change', { bubbles: true }))
  return true
}
for (const { el } of lengthFields) {
  el.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return
    // A valid value commits itself on Enter; only the rejected ones are ours to
    // push through, and only those may have their Enter taken away.
    if (commitTyped(el)) ev.preventDefault()
  })
  el.addEventListener('blur', () => {
    commitTyped(el)
  })
}

/** Steps, limits and unit suffixes all follow the selected unit. */
function applyUnitAttributes(): void {
  for (const { el, step } of lengthFields) {
    // The reference's size is typed, not nudged: any real measurement has to be
    // acceptable to the box, so it steps by nothing in particular.
    if (el === imageWidth || el === imageHeight) el.step = 'any'
    else el.step = String(unit === 'in' ? step.in : step.mm)
  }
  if (unit === 'in') {
    traceDetail.min = '0.002'
    traceDetail.max = '0.12'
    traceDetail.step = '0.005'
  } else {
    traceDetail.min = '0.05'
    traceDetail.max = '3'
    traceDetail.step = '0.05'
  }
  for (const el of document.querySelectorAll<HTMLElement>('.unit')) {
    el.textContent = unit === 'in' ? 'in' : 'mm'
  }
  unitSelect.value = unit
}

/**
 * Switch unit without touching the drawing: the current values are read in the
 * old unit, carried as millimetres, and written back in the new one.
 */
function setUnit(next: Unit): void {
  if (next === unit) return
  const carried = lengthFields.map(({ el }) => (el.value.trim() === '' ? null : readLength(el)))
  const detail = readLength(traceDetail) || 0.3

  unit = next
  editor.unit = next
  localStorage.setItem(UNIT_KEY, unit)
  applyUnitAttributes()

  lengthFields.forEach(({ el }, i) => {
    const mm = carried[i]
    if (mm !== null) el.value = formatField(mm, unit)
  })
  traceDetail.value = formatField(detail, unit)

  editor.statusMessage = unit === 'in' ? 'units: inches' : 'units: millimetres'
  renderPalette()
  refresh()
  editor.emit()
}

const gallery = initGallery(editor, refresh, () => void reloadShapes())
const preview = initPreview(editor)
repaintPreview = preview.repaint
initAbout(editor)

/**
 * SVG and DXF carry the cut path, so a crossing in it is flagged before the file
 * exists. The first press says what is wrong; a second press within a few
 * seconds exports anyway, because the drawing is still yours to send.
 */
let armedExport: { name: string; at: number } | null = null

function exportCut(name: 'svg' | 'dxf'): void {
  const check = editor.pathCheck()
  const problem = describeCheck(check)
  if (problem) {
    const now = Date.now()
    const armed = armedExport?.name === name && now - armedExport.at < 8000
    if (!armed) {
      armedExport = { name, at: now }
      editor.statusMessage = `${problem} in the cut path — press ${name.toUpperCase()} again to export anyway`
      editor.emit()
      return
    }
  }
  armedExport = null

  const cut = editor.cutPath()
  const file = `${safeName()}${cut ? '-cut' : ''}.${name}`
  if (name === 'svg') {
    // SVG states its own unit in the root element, so it is always millimetres.
    downloadText(file, toSVG(cut ?? editor.doc, { name: editor.doc.name }), 'image/svg+xml')
  } else {
    // The DXF goes out in the unit on screen. A CAM package told nothing assumes
    // its own — inches, usually — and a 300 mm plaque arrives 300 inches long, so
    // the numbers in the file have to be the numbers the machine expects.
    downloadText(file, toDXF(cut ?? editor.doc, { units: unit }), 'application/dxf')
  }
  // Where the drawing starts matters to a CAM that asks where to place it: the
  // file says so, so the status line does too.
  const note =
    name === 'dxf' ? ` (${unit === 'in' ? 'inches' : 'millimetres'}, corner at 0,0)` : ''
  editor.statusMessage = `wrote ${file}${cut ? ' (cut path)' : ''}${note}`
  editor.emit()
}

const commands: Record<string, () => void> = {
  'set-board': () => editor.setFrameSize(readLength(boardW), readLength(boardH)),
  'clear-board': () => editor.clearFrame(),
  new: () => {
    gallery.forget()
    editor.newDoc()
  },
  open: () => fileInput.click(),
  example: () => {
    gallery.forget()
    editor.loadExample()
  },
  'gallery-save': () => gallery.save(),
  gallery: () => gallery.show(),
  preview: () => preview.show(),
  'shape-save': () => void saveSelectionAsShape(),
  'shape-remove': () => void removeActiveShape(),
  // Compensation changes what the file means, so the name says which one it is.
  'export-svg': () => exportCut('svg'),
  'export-dxf': () => exportCut('dxf'),
  'export-json': () => downloadText(`${safeName()}.json`, toJSON(editor.doc), 'application/json'),
  'export-png': exportImage,
  undo: () => editor.undo(),
  redo: () => editor.redo(),
  copy: () => editor.copy(),
  paste: () => editor.paste(),
  dup: () => editor.duplicate(),
  del: () => editor.deleteSelection(),
  all: () => editor.selectAll(),
  'flip-h': () => editor.flip('h'),
  'flip-v': () => editor.flip('v'),
  'mirror-h': () => editor.mirror('h'),
  'mirror-v': () => editor.mirror('v'),
  weld: () => editor.weldSelected(),
  heal: () => editor.healGaps(),
  detach: () => editor.detach(),
  offset: () => {
    editor.offsetSelection(readLength(dxInput), readLength(dyInput))
    dxInput.value = '0'
    dyInput.value = '0'
  },
  place: () => editor.placeSelection(readLength(atX), readLength(atY)),
  align: () => {
    const mode = alignMode.value
    if (mode === 'board') editor.centreOnBoard()
    else if (mode === 'spread') {
      editor.spreadEvenly(spreadGap.value.trim() === '' ? null : readLength(spreadGap))
    } else if (mode === 'pack') {
      // An empty gap packs the row at one bit apart, which is the tightest the
      // machine can cut between two parts.
      editor.packSelection(spreadGap.value.trim() === '' ? editor.kerf.diameter : readLength(spreadGap))
    } else if (mode === 'nest') {
      // Keep the margin field truthful even if it was typed and not yet applied.
      if (nestMargin.value.trim() !== '') editor.setNestMargin(readLength(nestMargin) || 0)
      editor.nestOnBoard(spreadGap.value.trim() === '' ? editor.kerf.diameter : readLength(spreadGap))
    } else editor.alignSelection(mode as AlignMode)
  },
  fit: () => editor.zoomToFit(),
}

const commandButtons = [...document.querySelectorAll<HTMLButtonElement>('button[data-cmd]')]
for (const btn of commandButtons) {
  btn.addEventListener('click', (ev) => {
    const name = btn.dataset.cmd ?? ''
    // Shift-clicking a mirror button builds the copy on the other side.
    if (ev.shiftKey && name === 'mirror-h') {
      editor.mirror('h', 'min')
      return
    }
    if (ev.shiftKey && name === 'mirror-v') {
      editor.mirror('v', 'min')
      return
    }
    const cmd = commands[name]
    if (cmd) cmd()
  })
}

/* ------------------------------------------------------------------ *
 * Inputs
 * ------------------------------------------------------------------ */

docNameInput.addEventListener('change', () => {
  editor.doc.name = docNameInput.value.trim() || 'untitled'
  editor.emit()
})

for (const input of [boardW, boardH]) {
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault()
      editor.setFrameSize(readLength(boardW), readLength(boardH))
    }
  })
}

for (const input of [atX, atY]) {
  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault()
      editor.placeSelection(readLength(atX), readLength(atY))
    }
  })
}

/** A field left empty means "leave this side alone", not zero. */
const optionalLength = (el: HTMLInputElement): number | null =>
  el.value.trim() === '' ? null : readLength(el)

/*
 * Each size field sends only its own side, so the other one — which is showing
 * the current size — cannot be mistaken for a typed value. Afterwards the field
 * is refilled from the drawing, so a size that was refused (a curve asked to
 * stretch one way) leaves the real size visible rather than the number that was
 * turned down.
 *
 * A field only acts when its text differs from what it was last filled with.
 * Without that, the stale "80" still sitting in a focused field after an undo
 * would re-apply itself the moment focus left it, and the undo would look like it
 * had done nothing.
 */
const sizeBaseline = new Map<HTMLInputElement, string>()

function fillSizeField(field: HTMLInputElement, text: string): void {
  field.value = text
  sizeBaseline.set(field, text)
}

/** Has this field been edited since it was last filled from the drawing? */
const typedIn = (field: HTMLInputElement): boolean =>
  field.value.trim() !== '' && field.value !== sizeBaseline.get(field)

function applySizeWidth(): void {
  const width = optionalLength(sizeW)
  if (typedIn(sizeW) && width !== null) editor.resizeSelection(width, null, sizeEven.checked)
  const size = editor.selectionSize()
  fillSizeField(sizeW, size ? formatField(size.width, unit) : '')
}

function applySizeHeight(): void {
  const height = optionalLength(sizeH)
  if (typedIn(sizeH) && height !== null) editor.resizeSelection(null, height, sizeEven.checked)
  const size = editor.selectionSize()
  fillSizeField(sizeH, size ? formatField(size.height, unit) : '')
}

function applyLineLength(): void {
  const length = optionalLength(lineLength)
  if (typedIn(lineLength) && length !== null) editor.resizeLine(length)
  const line = editor.selectedLine()
  fillSizeField(lineLength, line ? formatField(line.length, unit) : '')
}

function applyLineAngle(): void {
  const degrees = Number(lineAngle.value)
  if (typedIn(lineAngle) && Number.isFinite(degrees)) editor.turnLine(degrees)
  const line = editor.selectedLine()
  fillSizeField(lineAngle, line ? String(Number(line.angle.toFixed(1))) : '')
}

/*
 * The width shapes drop at. Blank means the stamp's own size, so the field is
 * never filled from the editor — only from what was typed.
 */
function applyStampWidth(): void {
  if (stampWidth.value.trim() === '') {
    editor.setStampWidth(null)
    return
  }
  const mm = readLength(stampWidth)
  editor.setStampWidth(mm > 0 ? mm : null)
  // Refilled from the editor, so a rejected number cannot sit in the box.
  stampWidth.value = editor.stampWidth === null ? '' : formatField(editor.stampWidth, unit)
}

/*
 * Enter and leaving the field both apply. A number input does not reliably
 * commit on Enter across browsers, and a size that is typed and then ignored is
 * the sort of thing that gets discovered halfway through a cut.
 */
const sizeAppliers = new Map<HTMLInputElement, () => void>([
  [sizeW, applySizeWidth],
  [sizeH, applySizeHeight],
  [lineLength, applyLineLength],
  [lineAngle, applyLineAngle],
  [stampWidth, applyStampWidth],
])

for (const [field, apply] of sizeAppliers) {
  field.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter') return
    ev.preventDefault()
    apply()
  })
  field.addEventListener('change', apply)
}

gapInput.addEventListener('input', () => {
  editor.setMirrorGap(Math.max(0, readLength(gapInput)))
})

checkFix.addEventListener('click', () => {
  editor.fixCollisions()
  refresh()
})

snapInput.addEventListener('change', () => {
  editor.gridSnap = snapInput.checked
  editor.emit()
})

function applyKerf(): void {
  const mode = kerfMode.value
  const relief = reliefMode.value
  editor.setKerf({
    diameter: readLength(kerfDiameter) || 6,
    mode: mode === 'auto' || mode === 'outside' || mode === 'inside' ? mode : 'off',
    relief: relief === 'dogbone' || relief === 'tbone' ? relief : 'off',
  })
  refresh()
}

function applyTurnAngle(): void {
  editor.setRotateAngle(turnAngle.value.trim() === '' ? 0 : Number(turnAngle.value))
  refresh()
}

textValue.addEventListener('input', () => {
  editor.setText(textValue.value)
})
textValue.addEventListener('keydown', (ev) => {
  // Enter arms the tool so the next click on the canvas places the word.
  if (ev.key === 'Enter') {
    ev.preventDefault()
    editor.setTool('text')
    refresh()
  }
})

function applyTextSize(): void {
  const mm = readLength(textSize)
  if (mm > 0) editor.setTextSize(mm)
  refresh()
}

textSize.addEventListener('change', applyTextSize)
textSize.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') {
    ev.preventDefault()
    applyTextSize()
    editor.setTool('text')
  }
})

/** Blank means the font's own spacing; a number is the gap in the chosen unit. */
function applyTextSpacing(): void {
  const raw = textSpace.value.trim()
  editor.setTextSpacing(raw === '' ? null : readLength(textSpace))
  refresh()
}

textSpace.addEventListener('change', applyTextSpacing)
textSpace.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') {
    ev.preventDefault()
    applyTextSpacing()
    editor.setTool('text')
  }
})

turnAngle.addEventListener('change', applyTurnAngle)
turnAngle.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') {
    ev.preventDefault()
    applyTurnAngle()
  }
})

function applyNestMargin(): void {
  editor.setNestMargin(readLength(nestMargin) || 0)
  refresh()
}

nestMargin.addEventListener('change', applyNestMargin)
nestMargin.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') {
    ev.preventDefault()
    applyNestMargin()
  }
})

/**
 * Layer depths, in whichever unit is showing.
 *
 * Read by name rather than position so a field left blank keeps its stored depth
 * instead of silently becoming zero.
 */
function applyLayerDepths(): void {
  const fields: Array<[HTMLInputElement, 'outside' | 'inside' | 'engrave']> = [
    [layerOutside, 'outside'],
    [layerInside, 'inside'],
    [layerEngrave, 'engrave'],
  ]
  for (const [el, operation] of fields) {
    if (el.value.trim() === '') continue
    editor.setLayerDepth(operation, readLength(el))
  }
  refresh()
}

for (const el of [layerOutside, layerInside, layerEngrave]) {
  el.addEventListener('change', applyLayerDepths)
  el.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault()
      applyLayerDepths()
    }
  })
}

/** The board's thickness, in whichever unit is showing. */
function applyThickness(): void {
  if (stockField.value.trim() === '') return
  editor.setThickness(readLength(stockField))
  refresh()
}

stockField.addEventListener('change', applyThickness)
stockField.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') {
    ev.preventDefault()
    applyThickness()
  }
})

/** Tabs on the outline: a count and a width, read by name so blanks keep values. */
function applyTabs(): void {
  const next: { count?: number; width?: number } = {}
  if (tabCount.value.trim() !== '') next.count = Number(tabCount.value)
  if (tabWidth.value.trim() !== '') next.width = readLength(tabWidth)
  editor.setTabs(next)
  refresh()
}

for (const el of [tabCount, tabWidth]) {
  el.addEventListener('change', applyTabs)
  el.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault()
      applyTabs()
    }
  })
}

kerfMode.addEventListener('change', applyKerf)
reliefMode.addEventListener('change', applyKerf)
kerfDiameter.addEventListener('change', applyKerf)
kerfDiameter.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') {
    ev.preventDefault()
    applyKerf()
  }
})

traceRun.addEventListener('click', () => {
  editor.traceReference({
    mode: traceMode.value === 'centre' ? 'centre' : 'outline',
    detailMm: readLength(traceDetail) || 0.3,
    useArcs: traceArcs.checked,
    invert: traceInvert.checked,
  })
})

imageLoad.addEventListener('click', () => imageFile.click())
imageClear.addEventListener('click', () => editor.clearImage())
imageCentre.addEventListener('click', () => editor.centreImage())
imageOpacity.addEventListener('input', () => editor.setImageOpacity(Number(imageOpacity.value) / 100))
imageVisible.addEventListener('change', () => editor.setImageVisible(imageVisible.checked))
imageWidth.addEventListener('change', () => {
  const mm = readLength(imageWidth)
  if (mm > 0) editor.setImageWidth(mm, imageLocked)
})

imageHeight.addEventListener('change', () => {
  const mm = readLength(imageHeight)
  if (mm > 0) editor.setImageHeight(mm, imageLocked)
})

// The lock is remembered between loads, so a stretch is a decision you made once.
imageLockEl.addEventListener('change', () => {
  imageLocked = imageLockEl.checked
  localStorage.setItem(IMAGE_LOCK_KEY, imageLocked ? '1' : '0')
  editor.statusMessage = imageLocked
    ? 'reference locked to its own proportions'
    : 'reference unlocked — width and height are set on their own'
  editor.emit()
})
imageFile.addEventListener('change', () => {
  const file = imageFile.files?.[0]
  if (file) void loadReference(file)
  imageFile.value = ''
})

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0]
  if (!file) return
  file
    .text()
    .then((text) => {
      // A Shapesmith project is JSON; anything else is geometry from another
      // program — lettering from Inkscape, a motif, an old DXF.
      if (text.trimStart().startsWith('{')) {
        const doc = parseJSON(text)
        doc.name = file.name.replace(/\.json$/i, '')
        gallery.forget()
        editor.loadDoc(doc)
        refresh()
        return
      }

      const imported = importGeometry(text)
      if (!imported) {
        editor.statusMessage = 'That file is not a drawing I can read — try SVG, DXF or a Shapesmith JSON'
        editor.emit()
        return
      }
      editor.importShapes(imported, file.name)
      refresh()
    })
    .catch(() => {
      editor.statusMessage = 'That file is not a Shapesmith drawing'
      editor.emit()
    })
    .finally(() => {
      fileInput.value = ''
    })
})

/* ------------------------------------------------------------------ *
 * Status bar
 * ------------------------------------------------------------------ */

function updateReadouts(): void {
  const { x, y } = editor.mouse
  // The selected unit leads; the other one follows for reference.
  const alt: Unit = unit === 'mm' ? 'in' : 'mm'
  // formatLength takes millimetres and converts itself.
  const pair = (a: number, b: number, u: Unit): string =>
    `${formatLength(a, u)}, ${formatLength(b, u)} ${u}`
  coordsEl.textContent = `${pair(x, y, unit)} · ${pair(x, y, alt)}`
  zoomEl.textContent = `${Math.round(editor.cam.zoom * 100)}%`
}

function refresh(): void {
  docNameInput.value = editor.doc.name
  repaintPreview?.()
  updateReadouts()
  countsEl.textContent = `${nodeCount(editor.doc)} nodes · ${edgeCount(editor.doc)} edges`

  const frame = editor.doc.frame
  if (document.activeElement !== boardW) boardW.value = frame ? formatField(frame.width, unit) : ''
  if (document.activeElement !== boardH) boardH.value = frame ? formatField(frame.height, unit) : ''
  boardEl.textContent = frame
    ? `board ${formatLength(frame.width, unit)} × ${formatLength(frame.height, unit)} ${unit}`
    : 'no board'

  const nodeSel = editor.sel.nodes.size
  const edgeSel = editor.sel.edges.size
  selectionEl.textContent =
    nodeSel === 0 && edgeSel === 0
      ? 'no selection'
      : `${nodeSel} pt · ${edgeSel} edge${edgeSel === 1 ? '' : 's'}`

  if (document.activeElement !== nestMargin) nestMargin.value = formatField(editor.doc.nestMargin ?? 0, unit)
  if (document.activeElement !== turnAngle) turnAngle.value = String(Number(editor.rotateAngle.toFixed(3)))
  if (document.activeElement !== kerfDiameter) kerfDiameter.value = formatField(editor.kerf.diameter, unit)
  if (document.activeElement !== textSize) textSize.value = formatField(editor.textSize, unit)
  if (document.activeElement !== textSpace) {
    textSpace.value = editor.textSpacing === null ? '' : formatField(editor.textSpacing, unit)
  }
  if (document.activeElement !== textValue && textValue.value !== editor.textValue) {
    textValue.value = editor.textValue
  }
  textSizeUnit.textContent = unit
  textSpaceUnit.textContent = unit
  kerfMode.value = editor.kerf.mode
  reliefMode.value = editor.kerf.relief ?? 'off'
  kerfSummary.textContent = editor.kerfSummary()

  const layers = editor.doc.layers
  if (document.activeElement !== layerOutside) layerOutside.value = formatField(layers.outside, unit)
  if (document.activeElement !== layerInside) layerInside.value = formatField(layers.inside, unit)
  if (document.activeElement !== layerEngrave) layerEngrave.value = formatField(layers.engrave, unit)
  if (document.activeElement !== stockField) stockField.value = formatField(editor.doc.thickness, unit)
  if (document.activeElement !== tabCount) tabCount.value = String(editor.doc.tabs.count)
  if (document.activeElement !== tabWidth) tabWidth.value = formatField(editor.doc.tabs.width, unit)
  stockNote.textContent = editor.stockWarning().replace(/^\s*—\s*/, '')
  stockNote.hidden = stockNote.textContent === ''
  layerSummary.textContent = editor.layersSummary()

  const check = editor.pathCheck()
  const crossings = check.issues.length
  checkSummary.textContent =
    check.contours === 0
      ? 'check: nothing to cut yet'
      : crossings === 0
        ? `check: ${check.contours} contour${check.contours === 1 ? '' : 's'}, no crossings`
        : `check: ${describeCheck(check)} — marked in red`
  checkSummary.classList.toggle('warn', crossings > 0)

  // Only a collision between two pieces can be moved apart; a piece that crosses
  // itself has to be redrawn.
  const collisions = check.issues.filter((issue) => issue.kind === 'collision').length
  checkFix.hidden = collisions === 0
  checkFix.disabled = collisions === 0

  const image = editor.doc.image
  imageControls.hidden = !image
  imageLoad.textContent = image ? 'Replace…' : 'Load image…'
  imageClear.disabled = !image
  traceRun.disabled = !image || !editor.imageElement
  if (image) {
    if (document.activeElement !== imageWidth) imageWidth.value = formatField(image.width, unit)
  if (document.activeElement !== imageHeight) imageHeight.value = formatField(image.height, unit)
  imageLockEl.checked = imageLocked
    if (document.activeElement !== imageOpacity) {
      imageOpacity.value = String(Math.round(image.opacity * 100))
    }
    imageVisible.checked = image.visible
  }

  messageEl.textContent = editor.statusMessage
  hintEl.textContent = editor.hint()

  for (const btn of toolButtons) {
    btn.classList.toggle('active', btn.dataset.tool === editor.tool)
  }
  for (const btn of palette.querySelectorAll<HTMLButtonElement>('button')) {
    btn.classList.toggle('active', editor.tool === 'stamp' && btn.dataset.stamp === editor.stampId)
  }

  // Placement fields double as a position readout for the selection.
  const boxSelected = editor.selectionBounds()
  atX.disabled = !boxSelected
  atY.disabled = !boxSelected
  if (document.activeElement !== atX) atX.value = boxSelected ? formatField(boxSelected.minX, unit) : ''
  if (document.activeElement !== atY) atY.value = boxSelected ? formatField(boxSelected.minY, unit) : ''

  // The size fields are the readout and the way to change it: they show what the
  // selection measures and typing in one resizes it.
  const size = editor.selectionSize()
  sizeW.disabled = !size
  sizeH.disabled = !size
  //
  // A focused field is left alone only while it holds something typed and not yet
  // applied; otherwise it is refilled even mid-focus, so an undo cannot leave a
  // number on screen that the shape no longer has.
  if (document.activeElement !== sizeW || !typedIn(sizeW)) {
    fillSizeField(sizeW, size ? formatField(size.width, unit) : '')
  }
  if (document.activeElement !== sizeH || !typedIn(sizeH)) {
    fillSizeField(sizeH, size ? formatField(size.height, unit) : '')
  }

  // Length and angle belong to a single straight line; anything else leaves them
  // blank rather than showing a number that would not apply.
  const line = editor.selectedLine()
  lineLength.disabled = !line
  lineAngle.disabled = !line
  if (document.activeElement !== lineLength || !typedIn(lineLength)) {
    fillSizeField(lineLength, line ? formatField(line.length, unit) : '')
  }
  if (document.activeElement !== lineAngle || !typedIn(lineAngle)) {
    fillSizeField(lineAngle, line ? String(Number(line.angle.toFixed(1))) : '')
  }

  const nothingSelected = nodeSel === 0 && edgeSel === 0
  setShapeRemoveLabel()
  const disable: Record<string, boolean> = {
    'shape-save': nothingSelected,
    undo: !editor.canUndo,
    redo: !editor.canRedo,
    paste: !editor.clipboard,
    del: nothingSelected,
    'flip-h': nothingSelected,
    'flip-v': nothingSelected,
    'mirror-h': nothingSelected,
    'mirror-v': nothingSelected,
    detach: edgeSel === 0,
    weld: nodeSel < 2,
    offset: nothingSelected,
    place: nothingSelected,
    align: nothingSelected,
    'clear-board': !frame,
  }
  for (const btn of commandButtons) {
    const d = disable[btn.dataset.cmd ?? '']
    if (d !== undefined) btn.disabled = d
  }

  // Every change reaches the screen through here, which is exactly when the
  // drawing is worth keeping.
  scheduleAutosave()
}

unitSelect.addEventListener('change', () => setUnit(unitSelect.value === 'in' ? 'in' : 'mm'))

// The spacing field only means something for the spreading jobs, so it wakes up
// with them. The edge margin is a setting, and stays where it is.
function syncSpreadGap(): void {
  const spreading =
    alignMode.value === 'spread' || alignMode.value === 'pack' || alignMode.value === 'nest'
  spreadGap.disabled = !spreading
}
alignMode.addEventListener('change', syncSpreadGap)
syncSpreadGap()

/* ------------------------------------------------------------------ *
 * Autosave
 * ------------------------------------------------------------------ */

/** Long enough that a burst of edits is one write, short enough to survive a crash. */
const AUTOSAVE_DELAY = 800

let autosaveReady = false
let autosavePending = false
let autosaveTimer: number | undefined

function scheduleAutosave(): void {
  // The first save waits until the restore attempt is over: a queued write of
  // the empty starting page would otherwise overwrite the drawing being restored.
  if (!autosaveReady) return
  autosavePending = true
  if (autosaveTimer !== undefined) return
  autosaveTimer = window.setTimeout(() => {
    autosaveTimer = undefined
    saveAutosave()
  }, AUTOSAVE_DELAY)
}

function saveAutosave(): void {
  if (!autosavePending) return
  autosavePending = false
  void writeAutosave(editor.doc)
}

/** The tab closing, hiding or navigating away: write now rather than in a moment. */
function flushAutosave(): void {
  if (autosaveTimer !== undefined) {
    clearTimeout(autosaveTimer)
    autosaveTimer = undefined
  }
  saveAutosave()
}

async function restoreAutosave(): Promise<void> {
  const saved = await readAutosave()
  autosaveReady = true
  if (saved && hasContent(saved.doc)) {
    editor.restoreDoc(
      saved.doc,
      `restored your drawing from ${describeAge(Date.now() - saved.at)}`,
    )
  }
  refresh()
}

window.addEventListener('pagehide', flushAutosave)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushAutosave()
})

editor.onChange = refresh
canvas.addEventListener('pointermove', updateReadouts)
applyUnitAttributes()
// The markup's default is millimetres; express it in the stored unit.
traceDetail.value = formatField(parseField(traceDetail.defaultValue, 'mm') || 0.3, unit)
refresh()
void restoreAutosave()

// A page opened straight from a file has no local store in some browsers. Say it
// once at the start, rather than showing an empty gallery and quietly keeping
// nothing: the drawing and the exports still work, and the user should know that
// is all that will survive closing the tab.
void openDb().catch(() => {
  editor.statusMessage = NO_STORAGE_MESSAGE
  refresh()
})

// Handy for scripted checks from the console.
Object.assign(window, { shapesmith: editor })
