import { downloadText, parseJSON, toJSON } from '../geom/export'
import { checkDrawing, describeCheck } from '../geom/validate'
import type { Editor } from './editor'
import { newId } from './db'
import { listShapes, saveShape, type SavedShape } from './shapes'
import {
  backupText,
  drawingText,
  exportGeometry,
  readBackup,
  pickRestored,
  restoreKey,
  downloadDataUrl,
  fileFor,
  listDrawings,
  mimeFor,
  rasterise,
  removeDrawing,
  saveDrawing,
  shapeThumbUrl,
  thumbnailUrl,
  type GalleryFormat,
  type GalleryItem,
  type RestoredGallery,
} from './gallery'

const $ = <T extends HTMLElement>(selector: string): T => {
  const el = document.querySelector<T>(selector)
  if (!el) throw new Error(`Missing element: ${selector}`)
  return el
}

const FORMATS: GalleryFormat[] = ['svg', 'dxf', 'json', 'png']
const LABELS: Record<GalleryFormat, string> = {
  svg: 'Download SVG',
  dxf: 'Download DXF',
  json: 'Download JSON',
  png: 'Download PNG',
}

const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

export interface GalleryHandle {
  /** Save the drawing on the canvas into the gallery. */
  save: () => void
  /** Open the gallery panel. */
  show: () => void
  /** Forget which entry is loaded — after New or opening a file from disk. */
  forget: () => void
}

/**
 * The gallery panel.
 *
 * Saving writes the drawing under its own name; the entry that is loaded is the
 * one a second save overwrites, so Save behaves like a normal file save rather
 * than piling up copies. Every tab is generated from the stored JSON, and the
 * PNG tab is rasterised when you open it.
 */
export function initGallery(
  editor: Editor,
  refresh: () => void,
  /** Called after a restore, so shapes that arrived appear in the palette. */
  onShapes?: () => void,
): GalleryHandle {
  const root = $('#gallery')
  const listEl = $('#gallery-list')
  const emptyEl = $('#gallery-empty')
  const previewEl = $('#gallery-preview')
  const countEl = $('#gallery-count')
  const nameInput = $<HTMLInputElement>('#gallery-name')
  const openBtn = $<HTMLButtonElement>('#gallery-open')
  const renameBtn = $<HTMLButtonElement>('#gallery-rename')
  const deleteBtn = $<HTMLButtonElement>('#gallery-delete')
  const textEl = $<HTMLElement>('#gallery-text')
  const shotWrap = $('#gallery-shot-wrap')
  const shotEl = $<HTMLImageElement>('#gallery-shot')
  const downloadBtn = $<HTMLButtonElement>('#gallery-download')
  const backupBtn = $<HTMLButtonElement>('#gallery-backup')
  const restoreBtn = $<HTMLButtonElement>('#gallery-restore')
  const restoreInput = $<HTMLInputElement>('#gallery-restore-file')
  const restorePreview = $('#restore-preview')
  const restoreFile = $('#restore-file')
  const restoreSummary = $('#restore-summary')
  const restoreList = $('#restore-list')
  const restoreNote = $('#restore-note')
  const restoreConfirm = $<HTMLButtonElement>('#restore-confirm')
  const restoreCancel = $<HTMLButtonElement>('#restore-cancel')
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('#gallery-tabs button')]

  let items: GalleryItem[] = []
  let shapes: SavedShape[] = []
  let selectedId: string | null = null
  let openId: string | null = null
  let format: GalleryFormat = 'svg'
  let deleteArmed = false
  let pngCache: { id: string; dataUrl: string } | null = null
  let pngBusy = false

  const selected = (): GalleryItem | null => items.find((item) => item.id === selectedId) ?? null

  function say(message: string): void {
    editor.statusMessage = message
    editor.emit()
  }

  function setDeleteArmed(armed: boolean): void {
    deleteArmed = armed
    deleteBtn.textContent = armed ? 'Really delete?' : 'Delete'
    deleteBtn.classList.toggle('danger', armed)
  }

  function renderList(): void {
    listEl.replaceChildren()
    countEl.textContent = items.length === 0 ? '' : `${items.length} saved`
    backupBtn.disabled = items.length === 0 && shapes.length === 0

    for (const item of items) {
      const tile = document.createElement('button')
      tile.className = 'gallery-tile'
      tile.type = 'button'
      tile.dataset.id = item.id
      tile.classList.toggle('active', item.id === selectedId)
      tile.title = `${item.name} — saved ${dateFormat.format(item.savedAt)}`

      const shot = document.createElement('img')
      shot.className = 'gallery-thumb'
      shot.alt = ''
      shot.src = item.thumb || thumbnailUrl(parseJSON(item.json))
      tile.appendChild(shot)

      const label = document.createElement('span')
      label.className = 'gallery-label'
      label.textContent = item.name
      tile.appendChild(label)

      const when = document.createElement('span')
      when.className = 'gallery-when'
      when.textContent = dateFormat.format(item.savedAt)
      tile.appendChild(when)

      tile.addEventListener('click', () => select(item.id))
      listEl.appendChild(tile)
    }
  }

  function renderTabs(): void {
    for (const tab of tabs) {
      tab.classList.toggle('active', tab.dataset.format === format)
    }
    downloadBtn.textContent = LABELS[format]
    downloadBtn.disabled = !selected()
  }

  function renderText(item: GalleryItem): void {
    if (format === 'png') {
      textEl.hidden = true
      shotWrap.hidden = false
      void showPng(item)
      return
    }

    shotWrap.hidden = true
    textEl.hidden = false
    textEl.textContent = drawingText(item, format)
  }

  async function showPng(item: GalleryItem): Promise<void> {
    if (pngCache && pngCache.id === item.id) {
      shotEl.src = pngCache.dataUrl
      return
    }
    if (pngBusy) return

    pngBusy = true
    shotEl.removeAttribute('src')
    shotEl.alt = 'rendering…'
    const png = await rasterise(item.thumb || thumbnailUrl(parseJSON(item.json)), 1200)
    pngBusy = false
    if (!png) {
      shotEl.alt = 'this drawing could not be drawn as a PNG'
      return
    }
    pngCache = { id: item.id, dataUrl: png.dataUrl }
    shotEl.alt = item.name
    shotEl.src = png.dataUrl
  }

  function renderDetail(): void {
    const item = selected()
    renderTabs()

    emptyEl.hidden = !!item
    previewEl.hidden = !item
    if (!item) {
      pngCache = null
      nameInput.value = ''
      return
    }

    if (document.activeElement !== nameInput) nameInput.value = item.name
    setDeleteArmed(false)
    renderText(item)
  }

  function select(id: string | null): void {
    selectedId = id
    if (pngCache?.id !== id) pngCache = null
    renderList()
    renderDetail()
  }

  async function reload(keepSelection = true): Promise<void> {
    try {
      items = await listDrawings()
    } catch (error) {
      items = []
      say(error instanceof Error ? error.message : 'the gallery could not be read')
    }

    // The shape library shares the backup, so the panel counts it too.
    try {
      shapes = await listShapes()
    } catch {
      shapes = []
    }
    if (!keepSelection || !items.some((item) => item.id === selectedId)) {
      selectedId = items[0]?.id ?? null
    }
    renderList()
    renderDetail()
  }

  function save(): void {
    const doc = editor.doc
    const item: GalleryItem = {
      id: openId ?? newId(),
      name: doc.name.trim() || 'untitled',
      savedAt: Date.now(),
      json: toJSON(doc),
      thumb: thumbnailUrl(doc),
    }

    void saveDrawing(item)
      .then(() => {
        openId = item.id
        say(`saved “${item.name}” to the gallery`)
        if (!root.hidden) {
          selectedId = item.id
          return reload()
        }
        return undefined
      })
      .catch((error: unknown) => {
        say(error instanceof Error ? error.message : 'the drawing could not be saved')
      })
  }

  function openSelected(): void {
    const item = selected()
    if (!item) return

    try {
      const doc = parseJSON(item.json)
      editor.loadDoc(doc)
    } catch {
      say('that gallery entry is damaged and could not be opened')
      return
    }

    openId = item.id
    editor.statusMessage = `opened “${item.name}”`
    hide()
    refresh()
    editor.emit()
  }

  async function renameSelected(): Promise<void> {
    const item = selected()
    if (!item) return

    const name = nameInput.value.trim() || item.name
    if (name === item.name) {
      nameInput.value = item.name
      return
    }

    const updated: GalleryItem = { ...item, name }
    try {
      await saveDrawing(updated)
    } catch {
      say('the name could not be saved')
      return
    }

    if (openId === item.id) {
      editor.doc.name = name
      refresh()
    }
    await reload()
    say(`renamed to “${name}”`)
  }

  async function deleteSelected(): Promise<void> {
    const item = selected()
    if (!item) return
    if (!deleteArmed) {
      setDeleteArmed(true)
      return
    }

    try {
      await removeDrawing(item.id)
    } catch {
      say('that entry could not be deleted')
      return
    }

    if (openId === item.id) openId = null
    pngCache = null
    await reload(false)
    say(`deleted “${item.name}”`)
  }

  /** One file holding every saved drawing and every saved shape. */
  function backup(): void {
    if (items.length === 0 && shapes.length === 0) {
      say('nothing saved yet to back up')
      return
    }

    // Local date, not UTC: the file is named for the day it was taken.
    const stamp = new Date().toISOString().slice(0, 10)
    const filename = fileFor(`shapesmith-gallery-${stamp}`, 'json')
    downloadText(filename, backupText(items, shapes), 'application/json')

    const kept: string[] = []
    if (items.length > 0) kept.push(`${items.length} drawing${items.length === 1 ? '' : 's'}`)
    if (shapes.length > 0) kept.push(`${shapes.length} shape${shapes.length === 1 ? '' : 's'}`)
    say(`backed up ${kept.join(' and ')} to ${filename}`)
  }

  /**
   * A backup read but not yet written, waiting for the preview to be confirmed,
   * plus the entries ticked in it (all of them until you say otherwise).
   */
  let pending: { name: string; result: RestoredGallery; chosen: Set<string> } | null = null

  const plural = (n: number, one: string, many = `${one}s`): string =>
    `${n} ${n === 1 ? one : many}`

  /**
   * Read the chosen file and show what it would add, without writing anything.
   *
   * Restoring is the one action here that changes stored drawings, so it asks
   * first: the list is the new entries by name, and anything already saved or
   * unreadable is stated rather than listed, because those are not on offer.
   */
  async function previewRestore(file: File): Promise<void> {
    let result: RestoredGallery
    try {
      result = readBackup(await file.text(), {
        drawings: items.map((item) => item.id),
        shapes: shapes.map((shape) => shape.id),
      })
    } catch (error) {
      say(error instanceof Error ? error.message : 'that backup could not be read')
      return
    }

    const chosen = new Set<string>([
      ...result.entries.map((entry) => restoreKey('drawing', entry.id)),
      ...result.shapes.map((shape) => restoreKey('shape', shape.id)),
    ])

    pending = { name: file.name || 'backup', result, chosen }
    renderPreview()
    restorePreview.hidden = false
    restoreConfirm.focus()
  }

  function renderPreview(): void {
    if (!pending) return
    const { entries, shapes: newShapes, drawings, library } = pending.result
    const total = entries.length + newShapes.length

    restoreFile.textContent = pending.name

    const arriving: string[] = []
    if (entries.length > 0) arriving.push(plural(entries.length, 'drawing'))
    if (newShapes.length > 0) arriving.push(plural(newShapes.length, 'shape'))

    const damaged = drawings.damaged + library.damaged
    restoreSummary.textContent =
      total > 0
        ? `this file would add ${arriving.join(' and ')}`
        : damaged > 0
          ? 'nothing in this file could be read'
          : 'everything in this file is already saved'

    restoreList.replaceChildren()

    /** One tickable row: the thing, its picture, its kind, and a box. */
    const row = (
      name: string,
      kind: 'drawing' | 'shape',
      thumb: string,
      id: string,
    ): void => {
      const key = restoreKey(kind, id)
      const li = document.createElement('li')

      // The whole row is the label, so the picture and the name both tick it.
      const label = document.createElement('label')
      label.className = 'restore-row'

      const box = document.createElement('input')
      box.type = 'checkbox'
      box.className = 'restore-tick'
      box.checked = pending?.chosen.has(key) ?? true
      box.addEventListener('change', () => {
        if (!pending) return
        if (box.checked) pending.chosen.add(key)
        else pending.chosen.delete(key)
        renderConfirm()
      })

      const image = document.createElement('img')
      image.className = 'restore-thumb'
      image.alt = ''
      image.src = thumb

      const title = document.createElement('span')
      title.className = 'restore-name'
      title.textContent = name

      const tag = document.createElement('span')
      tag.className = 'restore-kind'
      tag.textContent = kind

      label.append(box, image, title, tag)
      li.appendChild(label)
      restoreList.appendChild(li)
    }

    // A drawing already carries its tile image; a shape is drawn the way the
    // palette draws it, so the row looks like the thing you are about to add.
    for (const entry of entries) row(entry.name, 'drawing', entry.thumb, entry.id)
    for (const shape of newShapes) row(shape.name, 'shape', shapeThumbUrl(shape), shape.id)

    if (total === 0) {
      const li = document.createElement('li')
      li.className = 'restore-empty'
      const none = document.createElement('span')
      none.className = 'restore-none'
      none.textContent =
        damaged > 0
          ? 'The file may be damaged or from a different tool.'
          : 'Open a different file, or press Cancel.'
      li.appendChild(none)
      restoreList.appendChild(li)
    }

    const notes: string[] = []
    const already = drawings.already + library.already
    if (already > 0) notes.push(`${plural(already, 'entry', 'entries')} already saved, left alone`)
    if (damaged > 0) notes.push(`${plural(damaged, 'record')} could not be read and will be skipped`)
    restoreNote.textContent = notes.join(' · ')
    restoreNote.hidden = notes.length === 0

    renderConfirm()
  }

  /**
   * The button says what it will do — the ticked count, not the file's — so a
   * partly ticked backup cannot be mistaken for a whole one.
   */
  function renderConfirm(): void {
    const total = (pending?.result.entries.length ?? 0) + (pending?.result.shapes.length ?? 0)
    const ticked = pending?.chosen.size ?? 0

    restoreConfirm.textContent =
      ticked === 0
        ? 'Restore'
        : ticked === total
          ? `Restore ${plural(ticked, 'item')}`
          : `Restore ${ticked} of ${total}`
    restoreConfirm.disabled = ticked === 0

    restoreNote.hidden = restoreNote.textContent === ''
  }

  function closePreview(): void {
    pending = null
    restorePreview.hidden = true
    restoreBtn.focus()
  }

  async function confirmRestore(): Promise<void> {
    if (!pending) return
    const { result, chosen } = pending
    const picking = pickRestored(result, chosen)
    restorePreview.hidden = true
    pending = null

    let written = 0
    for (const entry of picking.entries) {
      try {
        await saveDrawing(entry)
        written++
      } catch {
        // Counted below as unreadable: the entry simply did not land.
      }
    }

    let added = 0
    for (const shape of picking.shapes) {
      try {
        await saveShape(shape)
        added++
      } catch {
        // As above.
      }
    }

    await reload()
    if (added > 0) onShapes?.()

    const already = result.drawings.already + result.library.already
    const unchecked =
      result.entries.length - picking.entries.length + (result.shapes.length - picking.shapes.length)
    const failed = result.drawings.damaged + result.library.damaged + (picking.entries.length - written) + (picking.shapes.length - added)

    if (written + added === 0) {
      if (already > 0) say('nothing to restore — everything in that backup is already saved')
      else if (failed > 0) say('nothing could be read from that backup')
      else say('nothing was restored')
      return
    }

    const arrived: string[] = []
    if (written > 0) arrived.push(`${written} drawing${written === 1 ? '' : 's'}`)
    if (added > 0) arrived.push(`${added} shape${added === 1 ? '' : 's'}`)

    const parts = [`restored ${arrived.join(' and ')}`]
    if (already > 0) parts.push(`${already} already saved`)
    if (failed > 0) parts.push(`${failed} could not be read`)
    if (unchecked > 0) parts.push(`${unchecked} left unticked`)
    say(parts.join(', '))
  }

  /** The download that met a crossing and is waiting for a second press. */
  let exportArmed: { id: string; format: GalleryFormat } | null = null

  function downloadSelected(): void {
    const item = selected()
    if (!item) return

    // SVG and DXF carry the path the machine follows, so a crossing in it is
    // flagged before the file is written — the same rule as the main export.
    if (format === 'svg' || format === 'dxf') {
      const armed = exportArmed?.id === item.id && exportArmed.format === format
      if (!armed) {
        let problem: string | null = null
        try {
          // Relief holes touch the path they clear on purpose, so they are left
          // out of the check — the same rule as the main export.
          problem = describeCheck(
            checkDrawing(exportGeometry(parseJSON(item.json), { relief: false })),
          )
        } catch {
          problem = null
        }
        if (problem) {
          exportArmed = { id: item.id, format }
          say(`${problem} in this drawing — press again to download anyway`)
          return
        }
      }
    }
    exportArmed = null

    const filename = fileFor(item.name, format)
    if (format === 'png') {
      if (pngCache?.id === item.id) {
        downloadDataUrl(pngCache.dataUrl, filename)
        return
      }
      void rasterise(item.thumb || thumbnailUrl(parseJSON(item.json)), 2000).then((png) => {
        if (png) downloadDataUrl(png.dataUrl, filename)
      })
      return
    }

    downloadText(filename, drawingText(item, format), mimeFor(format))
    say(`downloaded ${filename}`)
  }

  function show(): void {
    root.hidden = false
    pngCache = null
    root.querySelector<HTMLElement>('.gallery-card')?.focus()
    void reload()
  }

  function hide(): void {
    root.hidden = true
    restorePreview.hidden = true
    pending = null
    nameInput.blur()
  }

  function forget(): void {
    openId = null
  }

  /* ---------------------------------------------------------------- *
   * Wiring
   * ---------------------------------------------------------------- */

  $('#gallery-close').addEventListener('click', hide)
  root.addEventListener('pointerdown', (ev) => {
    if (ev.target === root) hide()
  })
  document.addEventListener(
    'keydown',
    (ev) => {
      if (root.hidden) return

      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        // The preview is a step inside the dialog: Escape backs out of the file
        // first, and only then out of the gallery.
        if (!restorePreview.hidden) closePreview()
        else hide()
        return
      }

      // While the panel is up, canvas shortcuts must not reach the editor: a D
      // typed here should not switch tools or delete anything behind the dialog.
      const target = ev.target as HTMLElement | null
      const typing =
        !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      if (typing || ev.key === 'Tab' || ev.key === 'Enter' || ev.key === ' ') return
      ev.stopPropagation()
    },
    true,
  )

  openBtn.addEventListener('click', openSelected)
  renameBtn.addEventListener('click', () => void renameSelected())
  deleteBtn.addEventListener('click', () => void deleteSelected())
  downloadBtn.addEventListener('click', downloadSelected)
  backupBtn.addEventListener('click', backup)
  restoreBtn.addEventListener('click', () => {
    // Cleared first, so picking the same file twice still fires a change.
    restoreInput.value = ''
    restoreInput.click()
  })
  restoreInput.addEventListener('change', () => {
    const file = restoreInput.files?.[0]
    if (file) void previewRestore(file)
  })
  restoreConfirm.addEventListener('click', () => void confirmRestore())
  restoreCancel.addEventListener('click', closePreview)
  nameInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault()
      void renameSelected()
    }
    if (ev.key === 'Escape') {
      ev.preventDefault()
      nameInput.blur()
      const item = selected()
      if (item) nameInput.value = item.name
    }
  })

  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      const next = tab.dataset.format as GalleryFormat | undefined
      if (!next || !FORMATS.includes(next)) return
      format = next
      const item = selected()
      if (item) renderDetail()
      else renderTabs()
    })
  }

  return { save, show, forget }
}
