import { createWriteStream } from "node:fs"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { pipeline } from "node:stream/promises"

import type { ElementHandle, Page } from "puppeteer-core"

import { applyCleanup, clearFloatingUI } from "./cleanup.ts"
import type { CaptureOptions, ImageFormat, Options } from "./options.ts"
import { navigate, preparePage, revealForCapture } from "./prepare.ts"
import { createTextRecorder } from "./text.ts"
import { createImageRecorder, saveRasterPDF } from "./virtual.ts"

async function saveArchive(page: Page, file: string) {
  const session = await page.createCDPSession()
  try {
    const { data } = await session.send("Page.captureSnapshot", { format: "mhtml" })
    await writeFile(file, data)
  } finally {
    await session.detach()
  }
}

async function saveHTML(page: Page, file: string) {
  const html = await page.evaluate(() => {
    const copy = document.cloneNode(true)
    if (!(copy instanceof Document)) {
      throw new Error("Chrome could not clone the document for HTML export")
    }
    for (const element of copy.querySelectorAll("script, meta[http-equiv='refresh' i]")) {
      element.remove()
    }
    const base = copy.createElement("base")
    base.href = document.baseURI
    const charset = copy.createElement("meta")
    charset.setAttribute("charset", "utf-8")
    const policy = copy.createElement("meta")
    policy.httpEquiv = "Content-Security-Policy"
    policy.content = "script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'"
    copy.head.prepend(charset, policy, base)
    return "<!doctype html>\n" + copy.documentElement.outerHTML
  })
  await writeFile(file, html)
}

// Clip in both dimensions, keeping each raster at or below 16 megapixels
export function* imageTiles(width: number, height: number, tileHeight: number) {
  const w = Math.min(width, 4096)
  const h = Math.min(tileHeight, Math.floor((16 * 1024 * 1024) / w))
  let index = 0
  for (let y = 0; y < height; y += h) {
    for (let x = 0; x < width; x += w) {
      const suffix = width > w || height > h ? "-" + String(++index).padStart(4, "0") : ""
      yield { suffix, clip: { x, y, width: Math.min(w, width - x), height: Math.min(h, height - y) } }
    }
  }
}

async function saveImages(page: Page, scroller: ElementHandle<HTMLElement>, directory: string, format: ImageFormat, options: CaptureOptions) {
  const { width, height } = await page.evaluate(() => ({
    width: Math.max(innerWidth, document.scrollingElement!.scrollWidth),
    height: Math.max(innerHeight, document.scrollingElement!.scrollHeight),
  }))
  const names = []
  /* oxlint-disable no-await-in-loop -- Keep at most one screenshot buffer in memory */
  for (const { suffix, clip } of imageTiles(width, height, options.tileHeight)) {
    if (options.clean !== "off") {
      await scroller.evaluate(clearFloatingUI)
    }
    const name = options.baseName + suffix + "." + format
    await page.screenshot({
      path: path.join(directory, name),
      type: format === "jpg" ? "jpeg" : format,
      quality: format === "png" ? undefined : options.quality,
      clip,
      captureBeyondViewport: true,
    })
    names.push(name)
  }
  /* oxlint-enable no-await-in-loop */
  return names
}

export async function exportPage(page: Page, inputs: Options, directory: string) {
  page.setDefaultTimeout(inputs.timeout)
  await navigate(page, inputs)
  const { options, scroller, walk } = await preparePage(page, inputs)
  const text = await createTextRecorder(page, scroller, options, directory)
  const images = options.virtualized ? await createImageRecorder(page, options, directory) : undefined
  await walk(
    options.virtualized
      ? async () => {
          await text?.record()
          await images?.record(scroller)
        }
      : undefined,
  )
  await text?.finish()
  const tiles = await images?.finish()
  if (!options.virtualized && options.formats.some((type) => ["pdf", "jpg", "png", "webp"].includes(type))) {
    await revealForCapture(scroller, options)
    await applyCleanup(page, options)
  }

  const names = []
  /* oxlint-disable no-await-in-loop -- Each export shares the same live tab and can temporarily change its layout */
  for (const format of options.formats) {
    const name = options.baseName + "." + format
    const file = path.join(directory, name)
    switch (format) {
      case "md":
      case "txt":
        break
      case "mhtml":
        await saveArchive(page, file)
        break
      case "html":
        if (!options.virtualized) {
          await saveHTML(page, file)
        }
        break
      case "pdf": {
        if (tiles) {
          await saveRasterPDF(directory, tiles, file)
          break
        }
        const stream = await page.createPDFStream({ printBackground: true, preferCSSPageSize: true })
        await pipeline(stream, createWriteStream(file))
        break
      }
      default:
        names.push(...(tiles ? tiles.files.get(format)! : await saveImages(page, scroller, directory, format, options)))
        continue
    }
    names.push(name)
  }
  /* oxlint-enable no-await-in-loop */
  return names
}
