/**
 * The build panel: which version this is, when it was built, and what changed.
 *
 * It exists so the stamp in the header and on the printed quick-start sheet can be
 * followed up with a reason to trust them. Small and read-only: no settings live
 * here, so there is nothing to get wrong in it.
 */

import { notesFor } from './build-notes'
import type { Editor } from './editor'
import { REPORT_EMAIL, reportMailto } from './report'

const $ = <T extends HTMLElement>(selector: string): T => {
  const el = document.querySelector<T>(selector)
  if (!el) throw new Error(`Missing element: ${selector}`)
  return el
}

export interface AboutHandle {
  open: () => void
}

/** Everything the bug-report block is built from, so the formatter stays pure. */
export interface ReportInput {
  /** `v0.1.0 · 30 Oct 2026`, or `dev build`. */
  stamp: string
  browser: string
  platform: string
  screen: string
  units: string
  nodes: number
  edges: number
}

/**
 * The block `Copy details` puts on the clipboard.
 *
 * One field per line and no prose: it gets pasted into a message where the reader
 * wants to see the version, the build date and the browser without hunting for
 * them. A drawing that misbehaves is usually about its size, so the node and edge
 * counts come along.
 */
export function detailsReport(input: ReportInput): string {
  const [version, built] = splitStamp(input.stamp)
  return [
    'Shapesmith',
    `version: ${version}`,
    `built: ${built}`,
    `browser: ${input.browser}`,
    `platform: ${input.platform}`,
    `screen: ${input.screen}`,
    `units: ${input.units}`,
    `drawing: ${input.nodes} nodes · ${input.edges} edges`,
  ].join('\n')
}

/** `v0.1.0 · 30 Oct 2026` → its two halves, with a plain fallback. */
export function splitStamp(stamp: string): [string, string] {
  const [version, built] = stamp.split(' · ')
  return [version || 'unknown', built || 'unknown']
}

/**
 * Put text on the clipboard, and say whether it worked.
 *
 * The async clipboard needs a secure context and, in some browsers, a permission;
 * a page opened from a stick does not always have one. The old selection trick is
 * the fallback — it is deprecated but it is what still works there.
 */
async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall through to the older route rather than report a failure yet.
  }

  try {
    const field = document.createElement('textarea')
    field.value = text
    field.setAttribute('readonly', '')
    field.style.position = 'fixed'
    field.style.top = '-1000px'
    document.body.appendChild(field)
    field.select()
    const copied = document.execCommand('copy')
    field.remove()
    return copied
  } catch {
    return false
  }
}

/** `v0.1.0 · 30 Oct 2026` — the same string the sheet carries. */
function stampText(): string {
  return typeof __BUILD_STAMP__ === 'string' ? __BUILD_STAMP__ : 'dev build'
}

function versionText(): string {
  return typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0'
}

export function initAbout(editor: Editor): AboutHandle {
  const root = $('#about')
  const card = $<HTMLElement>('#about-card')
  const trigger = $<HTMLButtonElement>('#build-notes')
  const stampEl = $('#about-stamp')
  const summaryEl = $('#about-summary')
  const listEl = $('#about-changes')
  const notesHeading = $('#about-heading')
  const closeBtn = $<HTMLButtonElement>('#about-close')
  const copyBtn = $<HTMLButtonElement>('#about-copy')
  const reportBtn = $<HTMLButtonElement>('#about-report')
  const statusEl = $('#about-status')
  const detailsEl = $('#about-details')

  let filled = false

  function fill(): void {
    if (filled) return
    filled = true

    const notes = notesFor(versionText())
    stampEl.textContent = stampText()
    summaryEl.textContent = notes
      ? notes.summary
      : 'No release notes were written for this build — it is newer (or older) than the list in the app.'
    notesHeading.hidden = !notes
    listEl.hidden = !notes
    listEl.replaceChildren(
      ...(notes?.items ?? []).map((text) => {
        const li = document.createElement('li')
        li.textContent = text
        return li
      }),
    )
  }

  function open(): void {
    fill()
    root.hidden = false
    card.focus()
  }

  function hide(): void {
    if (root.hidden) return
    root.hidden = true
    trigger.focus()
  }

  let copyTimer = 0
  let statusTimer = 0

  /** The build details block, gathered from this build and this drawing. */
  function details(): string {
    return detailsReport({
      stamp: stampText(),
      browser: navigator.userAgent,
      platform: navigator.platform || 'unknown',
      screen: `${screen.width} × ${screen.height} @ ${window.devicePixelRatio || 1}×`,
      units: editor.unit,
      nodes: Object.keys(editor.doc.nodes).length,
      edges: Object.keys(editor.doc.edges).length,
    })
  }

  function say(text: string): void {
    statusEl.textContent = text
    statusEl.hidden = false
    window.clearTimeout(statusTimer)
    statusTimer = window.setTimeout(() => {
      statusEl.hidden = true
    }, 7000)
  }

  /**
   * Open a mail draft with the details filled in.
   *
   * A `mailto:` hands off to whatever the machine uses for mail — which on a shop
   * computer may be nothing at all, and in an embedded browser may be blocked. So
   * the same block goes on the clipboard as well, and the panel says so: if no
   * mail window appears, the report is still one paste away.
   */
  async function reportProblem(): Promise<void> {
    const text = details()
    const [version, date] = splitStamp(stampText())
    const url = reportMailto(text, version)

    const copied = await writeClipboard(text)

    try {
      const link = document.createElement('a')
      link.href = url
      link.rel = 'noopener'
      document.body.appendChild(link)
      link.click()
      link.remove()
    } catch {
      // A blocked hand-off is not a failure: the details are on the clipboard.
    }

    // Said as "prepared", not "sent" or even "opened": the hand-off is the OS's,
    // and this page cannot see whether a mail window appeared.
    say(
      copied
        ? `Mail draft prepared for ${REPORT_EMAIL} · built ${date} — if no mail window opened, the details are on the clipboard`
        : `Mail draft prepared for ${REPORT_EMAIL} · built ${date} — if no mail window opened, use Copy details`,
    )
  }

  /**
   * Put the build details on the clipboard for a bug report.
   *
   * If the clipboard refuses — a page from a stick with no permission, an old
   * browser — the block is shown in the panel instead of swallowed, so the report
   * can still be copied by hand.
   */
  async function copyDetails(): Promise<void> {
    const text = details()

    const copied = await writeClipboard(text)
    detailsEl.textContent = copied ? '' : text
    detailsEl.hidden = copied
    copyBtn.textContent = copied ? 'Copied' : 'Copy failed'

    window.clearTimeout(copyTimer)
    copyTimer = window.setTimeout(() => {
      copyBtn.textContent = 'Copy details'
    }, 1800)
  }

  copyBtn.addEventListener('click', () => void copyDetails())
  reportBtn.addEventListener('click', () => void reportProblem())
  trigger.addEventListener('click', open)
  closeBtn.addEventListener('click', hide)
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
        hide()
        return
      }
      // The drawing must not take shortcuts typed into an open dialog.
      const target = ev.target as HTMLElement | null
      const typing =
        !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      if (typing || ev.key === 'Tab') return
      ev.stopPropagation()
    },
    true,
  )

  return { open }
}
