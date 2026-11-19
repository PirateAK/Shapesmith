/**
 * Fold the production build into one HTML file.
 *
 * The shop computer does not need Node, a server or an internet connection: the
 * whole app is a single page whose script and stylesheet are inlined, so opening
 * it from a USB stick is enough. Nothing here is clever — read what Vite wrote,
 * put it inside the page, and keep the same file name for the result.
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildStamp } from './stamp.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist')
const source = join(dist, 'index.html')

if (!existsSync(source)) {
  console.error('no dist/index.html — run `npm run build` first')
  process.exit(1)
}

const read = (href) => readFileSync(join(dist, href.replace(/^\.?\//, '')), 'utf8')

let html = readFileSync(source, 'utf8')
let inlined = 0

html = html.replace(/<link\b[^>]*rel="stylesheet"[^>]*>/g, (tag) => {
  const href = /href="([^"]+)"/.exec(tag)?.[1]
  if (!href) return tag
  inlined++
  return `<style>\n${read(href)}\n</style>`
})

html = html.replace(/<script\b[^>]*type="module"[^>]*><\/script>/g, (tag) => {
  const src = /src="([^"]+)"/.exec(tag)?.[1]
  if (!src) return tag
  // A literal `</script` inside the bundle would end the element early.
  const js = read(src).replace(/<\/script/gi, '<\\/script')
  inlined++
  return `<script type="module">\n${js}\n</script>`
})

const target = join(dist, 'shapesmith.html')
writeFileSync(target, html)

const kb = (Buffer.byteLength(html) / 1024).toFixed(0)
console.log(`wrote dist/shapesmith.html — ${kb} kB, ${inlined} file${inlined === 1 ? '' : 's'} inlined`)

// The sheet that goes on the wall by the machine: one printable page, copied
// beside the build so it travels on the same stick and cannot drift from it.
// It carries the same stamp the app shows, so a printed copy can be matched
// against the app it came with.
const sheet = join(root, 'scripts', 'quick-start.html')
if (existsSync(sheet)) {
  const stamped = readFileSync(sheet, 'utf8').replace(
    /(<span class="stamp" id="build-stamp">)[\s\S]*?(<\/span>)/,
    (_match, open, close) => `${open}${buildStamp()}${close}`,
  )
  writeFileSync(join(dist, 'quick-start.html'), stamped)
  console.log(`wrote dist/quick-start.html — print it, one page, stamped ${buildStamp()}`)
}
