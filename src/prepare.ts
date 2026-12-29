import { setTimeout as sleep } from "node:timers/promises"

import { TimeoutError, type Page, type HTTPRequest, type ElementHandle } from "puppeteer-core"

import { applyCleanup, clearFloatingUI } from "./cleanup.ts"
import { findScroller, resolveCapture } from "./detect.ts"
import { expandContent } from "./expand.ts"
import { filterRequests } from "./filters.ts"
import type { Options, CaptureOptions } from "./options.ts"

// Background requests and clocks must not keep an otherwise usable page pending forever
async function settle(page: Page) {
  const dom = page.evaluate(async () => {
    let lastChange = performance.now()
    const observer = new MutationObserver(() => {
      lastChange = performance.now()
    })
    observer.observe(document, { subtree: true, childList: true, characterData: true })
    const start = performance.now()
    try {
      while (performance.now() - start < 2000) {
        // oxlint-disable-next-line no-await-in-loop -- Recheck the page after the next polling interval
        await new Promise((resolve) => setTimeout(resolve, 50))
        if (document.readyState === "complete" && document.fonts.status === "loaded" && performance.now() - lastChange >= 350) {
          break
        }
      }
    } finally {
      observer.disconnect()
    }
  })
  const network = page.waitForNetworkIdle({ idleTime: 350, timeout: 2000 }).catch((error) => {
    if (!(error instanceof TimeoutError)) {
      throw error
    }
  })
  await Promise.all([dom, network])
}

// Give newly requested rows and images a chance to arrive before a virtual list discards them
function trackLoads(page: Page) {
  const pending = new Set<HTTPRequest>()
  page.on("request", (request) => {
    if (["fetch", "xhr", "image", "font"].includes(request.resourceType())) {
      pending.add(request)
    }
  })
  page.on("requestfinished", (request) => pending.delete(request))
  page.on("requestfailed", (request) => pending.delete(request))
  return async () => {
    if (!pending.size) {
      return
    }
    const deadline = Date.now() + 1500
    while (pending.size && Date.now() < deadline) {
      // oxlint-disable-next-line no-await-in-loop -- Request events update the pending set during this wait
      await sleep(25)
    }
    // A long-polling endpoint should only cost us one wait
    pending.clear()
  }
}

export async function navigate(page: Page, options: Options) {
  page.on("dialog", (dialog) => dialog.dismiss())
  await filterRequests(page, options)
  let response
  try {
    response = await page.goto(options.url, { waitUntil: "domcontentloaded" })
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error
    }
    // Puppeteer includes the URL, potentially including a signed query string
    throw new Error("Navigation failed (" + (error.message.match(/net::\w+/)?.[0] || error.name) + ")", { cause: error })
  }
  if (!response || !response.ok()) {
    throw new Error("Navigation failed with HTTP " + (response?.status() ?? "no response"))
  }
  if (options.waitFor) {
    await page.waitForSelector(options.waitFor, { visible: true })
  }
  await settle(page)
}

async function advance(element: HTMLElement, atLimit: boolean, delay: number) {
  if (!element.isConnected) {
    throw new Error("Scroll container was replaced. Set wait-for to a selector inside the loaded page.")
  }
  const { scrollTop, scrollHeight, clientHeight } = element
  if (scrollHeight - clientHeight - scrollTop <= 1) {
    return false
  }
  if (atLimit) {
    throw new Error("Reached max-scroll-steps before the end of the page. Increase the limit or set it to 0 to skip scrolling.")
  }
  element.scrollTo({ top: scrollTop + Math.max(1, Math.floor(clientHeight * 0.85)), behavior: "instant" })
  if (element.scrollTop <= scrollTop) {
    throw new Error("Could not advance the scroll container. Check scroll-container or disable scrolling.")
  }
  // Even with a zero delay, let scroll handlers and the ensuing render run before reading the next rows
  await Promise.all([new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))), new Promise((resolve) => setTimeout(resolve, delay))])
  return true
}

export async function preparePage(page: Page, inputs: Options) {
  const visited = await page.evaluateHandle(() => new WeakSet<Element>())
  const prepare = async () => {
    await applyCleanup(page, inputs)
    if (inputs.expand && (await expandContent(page, visited))) {
      await settle(page)
    }
  }
  await prepare()
  const scroller = await page.evaluateHandle(findScroller, inputs.scrollContainer, inputs.blockSelector)
  const visual = inputs.formats.some((type) => ["pdf", "jpg", "png", "webp"].includes(type))
  const cleanUI = inputs.clean !== "off" && visual
  if (cleanUI) {
    await scroller.evaluate(clearFloatingUI)
  }

  if (inputs.maxSteps) {
    await scroller.evaluate(async (element) => {
      if (element !== document.scrollingElement) {
        element.scrollIntoView({ block: "nearest", behavior: "instant" })
      }
      element.style.setProperty("scroll-snap-type", "none", "important")
      element.scrollTo({ top: 0, behavior: "instant" })
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
  }
  const waitForLoads = trackLoads(page)
  const options = await resolveCapture(scroller, inputs)
  if (options.virtualized) {
    await waitForLoads()
  }
  async function walk(record?: () => Promise<void>) {
    let steps = 0
    /* oxlint-disable no-await-in-loop -- Capture visible rows before the next scroll can recycle them */
    while (options.maxSteps) {
      // Check for new rows after the apparent bottom, including delayed fetches
      const bottom = await scroller.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop <= 1)
      if (bottom) {
        await settle(page)
        await prepare()
      } else if (record && steps) {
        await applyCleanup(page, options)
        if (options.expand) {
          await expandContent(page, visited)
        }
      }
      if (record) {
        await waitForLoads()
        if (cleanUI) {
          await scroller.evaluate(clearFloatingUI)
        }
        await record()
      }
      if (!(await scroller.evaluate(advance, steps >= options.maxSteps, options.scrollDelay))) {
        break
      }
      steps++
    }
    /* oxlint-enable no-await-in-loop */
    if (options.maxSteps) {
      console.info("Reached the end of the page in " + steps + " scroll steps.")
      if (!record) {
        await scroller.evaluate((element) => element.scrollTo({ top: 0, behavior: "instant" }))
      }
    } else if (record) {
      await record()
    }
    await visited.dispose()
  }
  return { scroller, options, walk }
}

export async function revealForCapture(scroller: ElementHandle<HTMLElement>, options: CaptureOptions) {
  await scroller.evaluate(async (element) => {
    // A clipped app shell prints just the visible panel, even with full-page screenshots
    if (element !== document.scrollingElement) {
      for (let el: HTMLElement | null = element; el; el = el.parentElement) {
        // A fixed shell still clips its descendants to the viewport even with overflow visible
        if (["fixed", "absolute"].includes(getComputedStyle(el).position)) {
          el.style.setProperty("position", "relative", "important")
          el.style.setProperty("inset", "auto", "important")
        }
        for (const [property, value] of Object.entries({
          height: "auto",
          "max-height": "none",
          overflow: "visible",
          contain: "none",
          flex: "none",
        })) {
          el.style.setProperty(property, value, "important")
        }
      }
    }
    window.scrollTo({ top: 0, behavior: "instant" })
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    if (element !== document.scrollingElement && element.scrollHeight > document.scrollingElement!.scrollHeight + 1) {
      throw new Error("The document still clips its scroll panel. Use virtualized mode to capture the panel while scrolling.")
    }
  })
  if (options.clean !== "off") {
    await scroller.evaluate(clearFloatingUI)
  }
}
