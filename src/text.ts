import { appendFile } from "node:fs/promises"
import path from "node:path"

import type { ElementHandle, Page } from "puppeteer-core"
import TurndownService from "turndown"

import type { CaptureOptions } from "./options.ts"

export function markdownConverter() {
  const converter = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", emDelimiter: "*" })
  converter.keep(["table"])
  converter.addRule("summary", { filter: "summary", replacement: (content) => "\n\n" + content + "\n\n" })
  converter.addRule("pre", {
    filter: "pre",
    replacement: (_, node) => {
      const code = node.textContent.replace(/\n$/, "")
      const language =
        node
          .querySelector("code")
          ?.getAttribute("class")
          ?.match(/\blanguage-([\w+-]+)/)?.[1] || ""
      let fence = "```"
      for (const match of code.matchAll(/`{3,}/g)) {
        if (match[0].length >= fence.length) {
          fence = "`".repeat(match[0].length + 1)
        }
      }
      return "\n\n" + fence + language + "\n" + code + "\n" + fence + "\n\n"
    },
  })
  return converter
}

// This reader lives in the page. Only the next batch crosses the DevTools connection.
function textReader(scroller: HTMLElement, { blockSelector, formats, rowKey }: Pick<CaptureOptions, "blockSelector" | "rowKey" | "formats">) {
  const keys = new Set()
  const seen = new WeakSet()
  const markup = formats.includes("md") || formats.includes("html")
  const plain = formats.includes("txt")
  const omit = "script, style, noscript, template, [hidden], [aria-hidden=true], iframe, object, embed, link, meta, base"

  function htmlFor(node: HTMLElement) {
    const copy = document.importNode(node, true)
    for (const el of copy.querySelectorAll(omit)) {
      el.remove()
    }
    for (const el of [copy, ...copy.querySelectorAll<HTMLElement>("details:not([open]), [style]")]) {
      if (el.style?.display === "none" || el.style?.visibility === "hidden") {
        el.remove()
      }
      if (el.matches("details:not([open])")) {
        el.replaceChildren(...el.querySelectorAll(":scope > summary"))
      }
    }
    for (const el of [copy, ...copy.querySelectorAll("a[href], img")]) {
      const attr = el.matches("a[href]") ? "href" : el.matches("img") ? "src" : null
      if (!attr) {
        continue
      }
      const value = el.getAttribute(attr) || el.getAttribute("data-src")
      const url = value && URL.parse(value, document.baseURI)
      if (url && ["http:", "https:", "mailto:", "tel:"].includes(url.protocol)) {
        el.setAttribute(attr, url.href)
      } else {
        el.removeAttribute(attr)
      }
    }
    if (blockSelector) {
      // Recycled rows often use absolute positioning or transforms that would stack the saved rows on top of each other
      for (const el of [copy, ...copy.querySelectorAll("*")]) {
        for (const attr of el.getAttributeNames()) {
          if (/^(on.*|style|srcset|id)$/i.test(attr)) {
            el.removeAttribute(attr)
          }
        }
      }
    }
    return node === document.body ? copy.innerHTML : copy.outerHTML
  }

  // Split plain containers at block boundaries, keeping inline runs, code, lists and tables together
  function* documentBlocks(node: HTMLElement, depth = 0): Generator<HTMLElement> {
    if (node.matches(omit) || getComputedStyle(node).display === "none") {
      return
    }
    const container = node.matches("body, main, div, section, article, [role=main]")
    if (
      container &&
      depth < 24 &&
      node.childElementCount &&
      [...node.childNodes].every((child) => (child instanceof Element ? child.matches(omit + ", div, main, section, article, p, pre, blockquote, ul, ol, table, h1, h2, h3, h4, h5, h6, details, header, footer, nav, aside, figure, hr") : child.nodeType !== Node.TEXT_NODE || !child.textContent?.trim()))
    ) {
      for (const child of node.children) {
        if (child instanceof HTMLElement) {
          yield* documentBlocks(child, depth + 1)
        }
      }
    } else {
      yield node
    }
  }

  function* blocks() {
    if (!blockSelector) {
      yield* documentBlocks(document.body)
      return
    }
    const rows = [...document.querySelectorAll<HTMLElement>(blockSelector)]
    const top = scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top
    const position = (node: HTMLElement) => Math.round(node.getBoundingClientRect().top - top + scroller.scrollTop)
    if (rowKey) {
      rows.sort((a, b) => position(a) - position(b))
    }
    for (const node of rows) {
      const key =
        rowKey === "position"
          ? position(node) + "/" + Math.round(node.getBoundingClientRect().left)
          : rowKey
            ? node.getAttribute(rowKey)
            : node.dataset.blockId || node.dataset.index || node.dataset.rowKey || node.dataset.itemIndex || node.dataset.key || node.getAttribute("aria-rowindex") || node.getAttribute("aria-posinset") || node.id
      if (key ? keys.has(key) : seen.has(node)) {
        continue
      }
      if (!node.checkVisibility() || node.closest("[hidden], [aria-busy=true]") || node.matches(omit)) {
        continue
      }
      if (!node.textContent.trim() && !node.matches("img") && !node.querySelector("img")) {
        continue
      }
      if (key) {
        keys.add(key)
      } else {
        seen.add(node)
      }
      yield node
    }
  }

  return function* read() {
    let html = ""
    let text = ""
    for (const node of blocks()) {
      if (markup) {
        html += htmlFor(node) + "\n"
      }
      if (plain) {
        text += node.innerText + "\n"
      }
      if (html.length + text.length >= 128 * 1024) {
        yield { html, text }
        html = ""
        text = ""
      }
    }
    if (html || text) {
      yield { html, text }
    }
  }
}

export async function createTextRecorder(page: Page, scroller: ElementHandle<HTMLElement>, options: CaptureOptions, directory: string) {
  const types = options.formats.filter((format) => format === "md" || format === "txt" || (options.blockSelector && format === "html"))
  if (!types.length) {
    return undefined
  }
  const reader = await page.evaluateHandle(textReader, scroller, { blockSelector: options.blockSelector, rowKey: options.rowKey, formats: types })
  const converter = markdownConverter()
  const written = new Set()

  async function record() {
    const iterator = await reader.evaluateHandle((read) => read())
    try {
      /* oxlint-disable no-await-in-loop -- Append one batch in document order before pulling the next batch from Chrome */
      while (true) {
        const { done, value } = await iterator.evaluate((batch) => batch.next())
        if (done) {
          break
        }
        for (const format of types) {
          const content = format === "md" ? converter.turndown(value.html) : format === "html" ? value.html : value.text.trimEnd()
          if (!content) {
            continue
          }
          let separator = format === "md" && written.has(format) ? "\n" : ""
          if (format === "html" && !written.has(format)) {
            separator = `<!doctype html>\n<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'">\n`
          }
          await appendFile(path.join(directory, options.baseName + "." + format), separator + content + "\n")
          written.add(format)
        }
      }
      /* oxlint-enable no-await-in-loop */
    } finally {
      await iterator.dispose()
    }
  }

  return {
    record,
    async finish() {
      if (!options.blockSelector) {
        await record()
      }
      await reader.dispose()
      if (written.size !== types.length) {
        throw new Error("No text to export. Check block-selector, wait-for and the page content.")
      }
    },
  }
}
