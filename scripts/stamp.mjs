/**
 * One definition of "which build is this?", used by the app and the sheet.
 *
 * The version comes from package.json, so bumping that file is the whole ritual
 * for a new shipment. The date is the day the build ran, in a fixed format rather
 * than the machine's locale — a sheet printed in the shop and the app on the stick
 * have to read the same way for the comparison to mean anything.
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
]

export const APP_VERSION = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version

/** e.g. `v0.1.0 · 30 Oct 2026` */
export function buildStamp(date = new Date()) {
  const day = `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`
  return `v${APP_VERSION} · ${day}`
}
