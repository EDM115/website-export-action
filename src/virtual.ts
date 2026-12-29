import { createWriteStream } from "node:fs"
import { readFile, rename, writeFile } from "node:fs/promises"
import path from "node:path"
import { pipeline } from "node:stream/promises"

import type { ElementHandle, Page } from "puppeteer-core"

import type { CaptureOptions, ImageFormat } from "./options.ts"

interface Tiles {
  files: Map<ImageFormat, string[]>
  width: number
  heights: number[]
}

function visibleRegion(el: HTMLElement) {
  const root = el === document.scrollingElement
  const rect = el.getBoundingClientRect()
  const x = root ? 0 : Math.round(rect.left + el.clientLeft)
  const y = root ? 0 : Math.round(rect.top + el.clientTop)
  const width = root ? innerWidth : el.clientWidth
  const height = root ? innerHeight : el.clientHeight
  if (!width || !height || x < 0 || y < 0 || x + width > innerWidth || y + height > innerHeight) {
    throw new Error("The virtualized scroll panel must fit inside the viewport. Increase width or height, or check scroll-container.")
  }
  return { x: x + scrollX, y: y + scrollY, width, height, top: Math.round(el.scrollTop), total: el.scrollHeight }
}

// Chrome's print engine only sees currently mounted rows. Embed the already captured strips instead.
export async function saveRasterPDF(directory: string, tiles: Tiles, file: string) {
  const { default: PDFDocument } = await import("pdfkit")
  const pdf = new PDFDocument({ autoFirstPage: false, font: "" })
  async function render() {
    try {
      for (const [i, name] of tiles.files.get("jpg")!.entries()) {
        // oxlint-disable-next-line no-await-in-loop -- Stream PDF pages in order without loading all the images at once
        const image = await readFile(path.join(directory, name))
        const width = tiles.width * 0.75
        const height = tiles.heights[i]! * 0.75
        pdf.addPage({ size: [width, height], margin: 0 })
        pdf.image(image, 0, 0, { width, height })
      }
    } finally {
      pdf.end()
    }
  }
  await Promise.all([pipeline(pdf, createWriteStream(file)), render()])
}

export async function createImageRecorder(page: Page, options: CaptureOptions, directory: string) {
  const formats = new Set(options.formats.filter((type): type is ImageFormat => ["jpg", "png", "webp"].includes(type)))
  if (options.formats.includes("pdf")) {
    formats.add("jpg")
  }
  if (!formats.size) {
    return undefined
  }

  // Keep the compositor off the target origin, so the page cannot read or modify captured pixels
  const studio = await page.browser().newPage({ background: true })
  const files = new Map<ImageFormat, string[]>([...formats].map((format) => [format, []]))
  const heights: number[] = []
  let canvas: ElementHandle<HTMLCanvasElement>
  let width: number
  let limit: number
  let used = 0
  let cursor = 0

  async function flush() {
    if (!used) {
      return
    }
    heights.push(used)
    /* oxlint-disable no-await-in-loop -- Release each encoded tile before encoding another format */
    for (const [format, names] of files) {
      const mime = "image/" + (format === "jpg" ? "jpeg" : format)
      const data = await canvas.evaluate(
        (surface, height, mimeType, quality) => {
          let tile = surface
          if (height < surface.height) {
            tile = document.createElement("canvas")
            tile.width = surface.width
            tile.height = height
            tile.getContext("2d")!.drawImage(surface, 0, 0)
          }
          const url = tile.toDataURL(mimeType, quality / 100)
          if (!url.startsWith("data:" + mimeType + ";base64,")) {
            throw new Error("Chrome could not encode the captured tile")
          }
          return url.slice(url.indexOf(",") + 1)
        },
        used,
        mime,
        options.quality,
      )
      const name = options.baseName + "-" + String(names.length + 1).padStart(4, "0") + "." + format
      await writeFile(path.join(directory, name), Buffer.from(data, "base64"))
      names.push(name)
    }
    /* oxlint-enable no-await-in-loop */
    used = 0
  }

  async function record(scroller: ElementHandle<HTMLElement>) {
    const region = await scroller.evaluate(visibleRegion)
    if (!canvas) {
      width = region.width
      limit = Math.min(options.tileHeight, Math.floor((16 * 1024 * 1024) / width))
      canvas = await studio.evaluateHandle(
        (tileWidth, height) => {
          const surface = document.createElement("canvas")
          surface.width = tileWidth
          surface.height = height
          return surface
        },
        width,
        limit,
      )
    }
    if (region.width !== width || region.top > cursor) {
      throw new Error("The scroll area shifted during capture. Check scroll-container or increase scroll-delay.")
    }

    // Leave overlap for rows that only mount when fully visible. The final scroll may be shorter than a normal step.
    const bottom = !options.maxSteps || region.top + region.height >= region.total - 1
    const end = region.top + (bottom ? region.height : Math.ceil(region.height * 0.92))
    if (end <= cursor) {
      return
    }
    const clip = { x: region.x, y: region.y + cursor - region.top, width, height: end - cursor }
    const pixels = await page.screenshot({ clip, captureBeyondViewport: false, type: "png", encoding: "base64", optimizeForSpeed: true })
    const strip = await studio.evaluateHandle(async (data) => {
      // HTMLImageElement.decode can wait indefinitely for a paint in a background tab
      const response = await fetch("data:image/png;base64," + data)
      return createImageBitmap(await response.blob())
    }, pixels)
    let offset = 0
    /* oxlint-disable no-await-in-loop -- Finish writing a tile before reusing its canvas */
    while (cursor < end) {
      const count = Math.min(limit - used, end - cursor)
      await canvas.evaluate(
        (surface, image, sourceY, targetY, rows) => {
          surface.getContext("2d")!.drawImage(image, 0, sourceY, surface.width, rows, 0, targetY, surface.width, rows)
        },
        strip,
        offset,
        used,
        count,
      )
      offset += count
      cursor += count
      used += count
      if (used === limit) {
        await flush()
      }
    }
    /* oxlint-enable no-await-in-loop */
    await strip.evaluate((bitmap) => bitmap.close())
    await strip.dispose()
  }

  async function finish() {
    await flush()
    await studio.close()
    await Promise.all(
      [...files].map(async ([format, names]) => {
        if (names.length === 1) {
          const name = options.baseName + "." + format
          await rename(path.join(directory, names[0]!), path.join(directory, name))
          names[0] = name
        }
      }),
    )
    return { files, width, heights }
  }

  return { record, finish }
}
