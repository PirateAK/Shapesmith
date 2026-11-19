/**
 * What each stamped build changed, newest first.
 *
 * This is a hand-written list rather than a changelog parsed out of git: the
 * point is that the person at the machine can see, in the app they are holding,
 * what the stamp on the paper refers to. Add an entry when you bump `version` in
 * `package.json`; the About panel shows the entry for the version that is running
 * and says plainly when there is none.
 */

export interface BuildNotes {
  /** Matches `version` in package.json, without the `v`. */
  version: string
  /** One line for the top of the panel. */
  summary: string
  /** What changed, in the order it matters to someone cutting a part. */
  items: string[]
}

export const BUILD_NOTES: BuildNotes[] = [
  {
    version: '0.1.0',
    summary: 'The first build to carry a stamp. Everything here is in this copy.',
    items: [
      'Holding tabs — evenly spaced round the outline or placed by clicking it, dragged along the line, and written as real gaps in the DXF and SVG, including on the compensated path.',
      'Cut layers and depths — outside, inside and engrave on their own DXF layers, each named with its depth and cut in that order. Optional cutter compensation, dogbone and T-bone corner relief.',
      'Cut preview — plan bands and a shaded 3D relief, with your own bit profiles, the stock thickness, and a JPG to show a customer.',
      'Assembly — mirrored halves welded on the seam, rotation about a draggable pivot, single-stroke lettering, sketch recognition and image tracing.',
      'Exact sizes — type the selection’s width and height, drag a corner handle to scale a piece about its far corner on the grid, or type a single line’s length and angle. A width above the shape library sets the size stamps and saved shapes drop at.',
      'Workshop extras — nesting with a clamp margin, crossing and collision checks with a one-click clear, gallery with backup and restore, autosave, and inches or millimetres throughout.',
    ],
  },
]

/** The notes for a version, tolerating `v0.1.0 ` as well as `0.1.0`. */
export function notesFor(version: string): BuildNotes | null {
  const wanted = version.trim().replace(/^v/i, '')
  if (!wanted) return null
  return BUILD_NOTES.find((entry) => entry.version === wanted) ?? null
}
