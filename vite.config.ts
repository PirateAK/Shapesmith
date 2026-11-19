import { defineConfig } from 'vite'
import { APP_VERSION, buildStamp } from './scripts/stamp.mjs'

/**
 * Relative asset paths, so a built copy runs from any folder — a USB stick served
 * by a one-liner, or a subdirectory on a shop machine — instead of only from a
 * web root.
 *
 * The build stamp is baked in as a constant: the app shows it, the quick-start
 * sheet is stamped with the same function, so a printed sheet can be matched
 * against the copy on the stick.
 */
export default defineConfig({
  base: './',
  define: {
    __BUILD_STAMP__: JSON.stringify(buildStamp()),
    // The bare version, so the build panel can look up its own notes.
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
})
