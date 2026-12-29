import type { Page } from "puppeteer-core"

import { cosmeticRules } from "./filters.ts"
import type { Options } from "./options.ts"

// Hide identifiable consent UI without accepting terms or clicking unrelated controls
function cleanupSelectors(level: string) {
  const banners = [
    "#onetrust-consent-sdk",
    "#onetrust-banner-sdk",
    "#CybotCookiebotDialog",
    "#CybotCookiebotDialogBodyUnderlay",
    "#didomi-host",
    "#usercentrics-root",
    "#qc-cmp2-container",
    ".cc-window",
    ".cc-banner",
    "[aria-label*='cookie' i][role='dialog']",
    "[id*='gdpr' i][role='dialog']",
    "iframe[src*='consent.' i]",
    "iframe[title*='consent' i]",
  ]
  for (const word of ["cookie-banner", "cookie-consent", "cookie-notice", "cookie-popup", "consent-banner", "consent-modal", "gdpr-banner"]) {
    for (const variant of [word, word.replace("-", "_"), word.replace("-", "")]) {
      banners.push(`[id*="${variant}" i]`, `[class*="${variant}" i]`)
    }
  }
  if (level === "complete") {
    banners.push("ins.adsbygoogle", "[id^='google_ads_']", "[id^='div-gpt-ad']", "[data-ad-slot]", ".ad-container", ".ad-banner")
  }
  return banners.join(",")
}

const selectors = { off: "", banners: cleanupSelectors("banners"), complete: cleanupSelectors("complete") }

export async function applyCleanup(page: Page, { clean, hide }: Pick<Options, "clean" | "hide">) {
  const targets = [selectors[clean], hide].filter(Boolean).join(",")
  if (!targets) {
    return
  }
  await Promise.all(
    page.frames().map(async (frame) => {
      try {
        await frame.evaluate(
          (selector, rules) => {
            const elements = new Set(document.querySelectorAll<HTMLElement>(selector))
            for (const group of rules) {
              // A forgiving selector list lets older Chrome builds ignore unsupported selectors
              for (const el of document.querySelectorAll<HTMLElement>(":is(" + group + ")")) {
                elements.add(el)
              }
            }
            for (const element of elements) {
              if (element instanceof HTMLDialogElement && element.open) {
                element.close()
              }
              element.style.setProperty("display", "none", "important")
              element.hidden = true
            }
          },
          targets,
          cosmeticRules(page, frame.url()),
        )
      } catch (error) {
        // A third-party frame can disappear or navigate while it is being cleaned
        if (frame === page.mainFrame()) {
          throw error
        }
      }
    }),
  )
}

// Probe the painted edges and center instead of forcing style resolution on every node in a long page
export function clearFloatingUI(scroller: HTMLElement) {
  const root = scroller === document.scrollingElement
  // An open modal makes every other element inert, including the layers behind it during hit testing
  for (const modal of document.querySelectorAll<HTMLElement>("dialog:modal, [popover]:popover-open")) {
    if (modal.contains(scroller) || modal.querySelector("main, [role=main], article, .notion-scroller")) {
      continue
    }
    if (modal instanceof HTMLDialogElement) {
      modal.close()
    } else {
      modal.hidePopover()
    }
  }
  const bounds = root ? { left: 0, top: 0, width: innerWidth, height: innerHeight } : scroller.getBoundingClientRect()
  const candidates = new Set(document.querySelectorAll("body > *, dialog[open], [role=dialog], [aria-modal=true], header, footer, [role=banner], [style*='fixed'], [style*='sticky'], [class*='fixed' i], [class*='sticky' i], [class*='popup' i]"))
  for (const x of [8, bounds.width / 2, bounds.width - 8]) {
    for (const y of [8, bounds.height / 2, bounds.height - 8]) {
      for (const hit of document.elementsFromPoint(bounds.left + x, bounds.top + y)) {
        for (let el: Element | null = hit; el; el = el.parentElement) {
          candidates.add(el)
        }
      }
    }
  }

  for (const el of candidates) {
    if (!(el instanceof HTMLElement) || el.contains(scroller) || el.matches("html, body, main, article, [role=main]")) {
      continue
    }
    const position = getComputedStyle(el).position
    if (position === "sticky") {
      el.style.setProperty("position", "relative", "important")
      el.style.setProperty("inset", "auto", "important")
      continue
    }
    const popup = el.matches("[role=dialog], [aria-modal=true], [class*='backdrop' i], [class*='overlay' i]")
    if (position !== "fixed" && !(popup && position === "absolute")) {
      continue
    }
    const rect = el.getBoundingClientRect()
    if (!popup && rect.width >= innerWidth * 0.8 && rect.height >= innerHeight * 0.6) {
      continue
    }
    if (el.querySelector("main, [role=main], article, .notion-scroller")) {
      continue
    }
    if (el instanceof HTMLDialogElement && el.open) {
      el.close()
    }
    el.style.setProperty("display", "none", "important")
    el.hidden = true
  }
}
