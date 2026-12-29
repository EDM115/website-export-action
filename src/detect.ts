import type { ElementHandle } from "puppeteer-core"

import type { CaptureOptions, Options } from "./options.ts"

// Favor a visible reading area over a taller sidebar, without measuring every descendant
export function findScroller(selector: string, blockSelector: string): HTMLElement {
  if (selector) {
    const element = document.querySelector(selector)
    if (!(element instanceof HTMLElement)) {
      throw new Error("scroll-container did not match an HTML element")
    }
    return element
  }

  const root = document.scrollingElement instanceof HTMLElement ? document.scrollingElement : document.documentElement
  const candidates = new Set([root])
  function include(element: Element | null) {
    for (let el = element; el && el !== root; el = el.parentElement) {
      if (!(el instanceof HTMLElement)) {
        continue
      }
      if (candidates.has(el)) {
        break
      }
      candidates.add(el)
    }
  }

  const block = blockSelector ? document.querySelector(blockSelector) : null
  include(block)
  for (const x of [0.2, 0.5, 0.8]) {
    for (const y of [0.25, 0.5, 0.75]) {
      for (const el of document.elementsFromPoint(innerWidth * x, innerHeight * y)) {
        include(el)
      }
    }
  }
  const landmarks = document.querySelectorAll("main, [role=main], article, .notion-scroller, [role=grid], [role=feed], [role=list], [data-virtuoso-scroller]")
  for (let i = 0; i < Math.min(landmarks.length, 48); i++) {
    include(landmarks[i]!)
  }

  let best = root
  let highest = 0
  for (const el of candidates) {
    const extent = el.scrollHeight - el.clientHeight
    if (extent <= 1 || !el.clientHeight || !el.clientWidth) {
      continue
    }
    if (el !== root && !/auto|scroll/.test(getComputedStyle(el).overflowY)) {
      continue
    }
    const rect = el.getBoundingClientRect()
    const width = el === root ? innerWidth : Math.min(rect.right, innerWidth) - Math.max(rect.left, 0)
    const height = el === root ? innerHeight : Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0)
    if (width <= 0 || height <= 0) {
      continue
    }
    const fraction = Math.min(1, (width * height) / (innerWidth * innerHeight))
    let score = Math.sqrt(fraction) * Math.min(4, Math.log2(1 + extent / height))
    if (el.closest("main, [role=main], article, .notion-scroller, [role=feed], [role=grid]")) {
      score *= 1.8
    }
    if (el.closest("aside, nav, [role=navigation], [role=complementary], pre, textarea")) {
      score *= 0.15
    }
    if (el !== root && block && el.contains(block)) {
      score += 10
    }
    if (score > highest) {
      best = el
      highest = score
    }
  }
  return best
}

// Runs inside Chrome. A large scrollHeight or a list of IDs alone is insufficient evidence of recycling.
async function detectRows(scroller: HTMLElement, delay: number, probe: boolean, force: boolean) {
  const keys = ["data-block-id", "data-index", "data-row-key", "data-item-index", "data-key", "aria-rowindex", "aria-posinset", "id"]
  const root = scroller === document.scrollingElement
  const height = root ? innerHeight : scroller.clientHeight
  const extent = scroller.scrollHeight - height
  if (!force && (!probe || extent < height / 2)) {
    return undefined
  }

  // A row's children can have their own IDs. Group direct siblings under the same list before comparing windows.
  const parents = new Set<HTMLElement>()
  const rect = scroller.getBoundingClientRect()
  for (const fraction of [0.1, 0.35, 0.6, 0.85]) {
    const x = root ? innerWidth / 2 : rect.left + rect.width / 2
    const y = (root ? 0 : rect.top) + height * fraction
    for (const hit of document.elementsFromPoint(x, y)) {
      if (!scroller.contains(hit)) {
        continue
      }
      // The pointer can land on the spacer itself when unkeyed rows only span their text
      for (let el: Element | null = hit; el && scroller.contains(el); el = el.parentElement) {
        if (el instanceof HTMLElement) {
          parents.add(el)
        }
      }
    }
  }
  const hints = scroller.querySelectorAll("[data-index], [data-row-key], [data-item-index], [data-key], [aria-rowindex], [aria-posinset], [data-block-id], [role=listitem], [role=row], [style*='translate'], [style*='absolute']")
  for (let i = 0; i < Math.min(hints.length, 64); i++) {
    const parent = hints[i]!.parentElement
    if (parent) {
      parents.add(parent)
    }
  }
  function pathTo(el: HTMLElement): string {
    if (el.id && document.getElementById(el.id) === el) {
      return "#" + CSS.escape(el.id)
    }
    if (!el.parentElement) {
      return ":root"
    }
    return pathTo(el.parentElement) + " > :nth-child(" + (Array.prototype.indexOf.call(el.parentElement.children, el) + 1) + ")"
  }
  function position(el: HTMLElement) {
    return Math.round(el.getBoundingClientRect().top + scroller.scrollTop)
  }
  const groups = []
  for (const parent of parents) {
    if (parent.childElementCount < 2 || parent.childElementCount > 1000 || parent.closest("nav, aside, [role=navigation]")) {
      continue
    }
    const rows = [...parent.children].filter((el): el is HTMLElement => el instanceof HTMLElement && !el.hidden && !el.matches("script, style, template, [aria-hidden=true]"))
    const key = keys.find((attr) => rows.filter((el) => el.hasAttribute(attr)).length >= Math.max(2, rows.length * 0.65))
    const row = rows.find((el) => (key ? el.hasAttribute(key) : el.checkVisibility()))
    if (!row) {
      continue
    }
    const matcher = key ? "[" + key + "]" : row.localName
    const members = rows.filter((el) => el.matches(matcher) && el.checkVisibility())
    if (members.length < 2) {
      continue
    }
    const positioned = members.slice(0, 4).some((el) => {
      const style = getComputedStyle(el)
      return style.position === "absolute" || style.transform !== "none"
    })
    const bounds = parent.getBoundingClientRect()
    if (!positioned && !key && bounds.height < 0.5 * height) {
      continue
    }
    const sample = members.slice(0, 12).map((node) => ({
      node,
      value: key && node.getAttribute(key),
      top: position(node),
      text: node.textContent.slice(0, 120),
    }))
    const span = members.at(-1)!.getBoundingClientRect().bottom - members[0]!.getBoundingClientRect().top
    groups.push({ key, sample, selector: pathTo(parent) + " > " + matcher, positioned, size: members.length, span })
  }
  if (!groups.length) {
    return undefined
  }

  const paint = async (top: number) => {
    scroller.scrollTo({ top, behavior: "instant" })
    await Promise.all([new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))), new Promise((resolve) => setTimeout(resolve, Math.max(100, delay)))])
  }
  const moved = probe && extent > 1
  // Some grids render a few extra screens above and below the visible window
  const overscan = groups.filter((group) => group.positioned && group.span < extent).map((group) => group.span)
  if (moved) {
    await paint(Math.min(extent, height * 10, Math.max(height * 2.5, ...overscan)))
  }
  try {
    let best
    for (const group of groups) {
      const { key, sample, selector, positioned } = group
      const current = document.querySelectorAll<HTMLElement>(selector)
      if (!current.length) {
        continue
      }
      const currentKeys = key && new Set([...current].map((el) => el.getAttribute(key)))
      const lostKeys = currentKeys ? sample.filter((item) => !currentKeys.has(item.value ?? null)).length : 0
      const replaced = sample.filter(({ node }) => !node.isConnected).length
      const shifted = sample.filter(({ node, top, text }) => node.isConnected && Math.abs(position(node) - top) > height * 0.25 && node.textContent.slice(0, 120) !== text).length
      const threshold = Math.max(2, Math.ceil(sample.length / 3))
      const remounted = replaced >= threshold && !key && current.length <= group.size * 1.5
      const changed = sample.filter(({ top, text }, i) => {
        const row = current[i]
        return !row || Math.abs(position(row) - top) > 2 || row.textContent.slice(0, 120) !== text
      }).length
      const recycling = shifted >= threshold || (changed >= threshold && (lostKeys >= threshold || remounted))
      if (!force && !recycling) {
        continue
      }
      // An ID attached to a reusable slot is not a logical row identifier
      const rowKey = key && (lostKeys || !recycling) ? key : "position"
      const score = (recycling ? 100 : 0) + (key && key !== "id" ? 30 : 0) + (positioned ? 15 : 0) + sample.length
      if (!best || score > best.score) {
        best = { selector, rowKey, score }
      }
    }
    return best
  } finally {
    if (moved) {
      await paint(0)
    }
  }
}

export async function resolveCapture(scroller: ElementHandle<HTMLElement>, inputs: Options): Promise<CaptureOptions> {
  const needsRows = inputs.formats.some((type) => ["md", "txt", "html"].includes(type))
  const force = inputs.virtualized === "true"
  const inspect = !inputs.blockSelector && (inputs.virtualized === "auto" || (force && needsRows))
  const match = inspect ? await scroller.evaluate(detectRows, inputs.scrollDelay, inputs.maxSteps > 0, force) : undefined
  const virtualized = force || Boolean(match)
  const blockSelector = inputs.blockSelector || match?.selector || ""
  if (virtualized && inputs.formats.includes("mhtml")) {
    throw new Error("Chrome can only archive the current DOM. Replace raw or mhtml with html for a virtualized page.")
  }
  if (virtualized && needsRows && !blockSelector) {
    throw new Error("Could not identify repeating rows. Provide a block-selector matching each list item.")
  }
  const area = await scroller.evaluate((el) => (el === document.scrollingElement ? "document" : el.localName + (el.id ? "#" + CSS.escape(el.id) : "")))
  console.info("Scroll area " + area + ", " + (virtualized ? "virtualized capture" : "document capture") + (blockSelector ? ", rows " + JSON.stringify(blockSelector) : ""))
  return { ...inputs, blockSelector, virtualized, rowKey: match?.rowKey }
}
