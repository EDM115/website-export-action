import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"

import type { FiltersEngine } from "@ghostery/adblocker"
import type { HTTPRequest, Page } from "puppeteer-core"

import type { Options } from "./options.ts"

const blockedHosts = new Set([
  "doubleclick.net",
  "googlesyndication.com",
  "adservice.google.com",
  "adsystem.com",
  "amazon-adsystem.com",
  "adnxs.com",
  "criteo.com",
  "taboola.com",
  "outbrain.com",
  "connect.facebook.net",
  "quantserve.com",
  "moatads.com",
  "scorecardresearch.com",
  "zedo.com",
  "rubiconproject.com",
  "1rx.io",
  "google-analytics.com",
])

export function isBlockedHost(url: string) {
  let host = URL.parse(url)?.hostname.replace(/\.$/, "")
  while (host) {
    if (blockedHosts.has(host)) {
      return true
    }
    const dot = host.indexOf(".")
    if (dot === -1) {
      return false
    }
    host = host.slice(dot + 1)
  }
  return false
}

const lists = [
  { name: "easylist", url: "https://easylist.to/easylist/easylist.txt", hours: 96 },
  { name: "easyprivacy", url: "https://easylist.to/easylist/easyprivacy.txt", hours: 96 },
  { name: "hagezi-light", url: "https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/adblock/light.txt", hours: 8 },
]

// Each list can fall back to its own last good copy during an outage
async function loadList({ name, url, hours }: (typeof lists)[number], directory: string) {
  const file = path.join(directory, name + ".txt")
  let cached = ""
  try {
    const info = await stat(file)
    const data = await readFile(file, "utf8")
    if (data.startsWith("[Adblock Plus")) {
      cached = data
    }
    if (cached && Date.now() - info.mtimeMs < hours * 3600000) {
      return cached
    }
  } catch {
    // First run or unavailable cache
  }
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(6000) })
    if (!response.ok) {
      throw new Error("HTTP " + response.status)
    }
    const text = await response.text()
    if (!text.startsWith("[Adblock Plus") || text.length < 100000) {
      throw new Error("Unexpected list contents")
    }
    try {
      await mkdir(directory, { recursive: true })
      const temporary = file + "." + process.pid
      await writeFile(temporary, text, { flag: "wx" })
      await rename(temporary, file)
    } catch {
      console.warn("Could not cache " + name + ", using the downloaded list in memory.")
    }
    return text
  } catch {
    console.warn("Could not refresh " + name + (cached ? ", using the cached copy." : ", using built-in fallback rules."))
    return cached
  }
}

export async function loadBlocker(root = process.env.RUNNER_TEMP || process.env.XDG_CACHE_HOME || path.join(homedir(), ".cache")) {
  const data = await Promise.all(lists.map((list) => loadList(list, path.join(root, "website-export-action"))))
  if (!data.some(Boolean)) {
    return undefined
  }
  const { FiltersEngine, Request } = await import("@ghostery/adblocker")
  const engine = FiltersEngine.parse(data.join("\n"), { loadExtendedSelectors: false, loadCSPFilters: false })
  const classes: string[] = []
  const ids: string[] = []
  for (const rule of engine.cosmetics.getFilters()) {
    if (rule.isClassSelector()) {
      classes.push(rule.getSelector().slice(1))
    }
    if (rule.isIdSelector()) {
      ids.push(rule.getSelector().slice(1))
    }
  }

  const fallback = data.includes("")
  const styles = new Map<string, string[]>()
  return {
    blocks(request: HTTPRequest) {
      const frame = request.frame()
      const type = request.isNavigationRequest() ? "sub_frame" : request.resourceType()
      const sourceUrl = (type === "sub_frame" ? frame?.parentFrame() : frame)?.url() || request.page()?.url()
      const result = engine.match(Request.fromRawDetails({ url: request.url(), sourceUrl, type: type === "emailverification" ? "other" : type }))
      return result.match || (!result.exception && fallback && isBlockedHost(request.url()))
    },
    styles(url: string) {
      if (!/^https?:/.test(url)) {
        return []
      }
      const cached = styles.get(url)
      if (cached) {
        return cached
      }
      const { hostname, domain } = Request.fromRawDetails({ url, type: "main_frame" })
      const rules = cosmeticStyles(engine, url, hostname, domain || hostname, classes, ids)
      if (styles.size < 8) {
        styles.set(url, rules)
      }
      return rules
    },
  }
}

function cosmeticStyles(engine: FiltersEngine, url: string, hostname: string, domain: string, classes: string[], ids: string[]) {
  // Only install plain hiding rules, never scripts, redirects or custom style declarations from a subscription
  const { styles } = engine.getCosmeticsFilters({ url, hostname, domain, classes, ids, getInjectionRules: false, getExtendedRules: false })
  return styles.split("}").flatMap((rule) => {
    const [selectors, style] = rule.split("{")
    return selectors && style?.trim() === "display: none !important;" ? [selectors.trim()] : []
  })
}

type Blocker = NonNullable<Awaited<ReturnType<typeof loadBlocker>>>
const blockers = new WeakMap<Page, Blocker>()

export async function filterRequests(page: Page, { clean, blockMedia, url }: Options) {
  if (clean !== "complete" && !blockMedia) {
    return
  }
  const blocker = clean === "complete" ? await loadBlocker() : undefined
  if (blocker) {
    blockers.set(page, blocker)
    await page.evaluateOnNewDocument(
      (origin, rules) => {
        if (location.origin !== origin || window !== window.top) {
          return
        }
        const sheet = new CSSStyleSheet()
        sheet.replaceSync(rules.map((selector) => selector + " { display:none !important }").join("\n"))
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet]
      },
      new URL(url).origin,
      blocker.styles(url),
    )
  }
  await page.setRequestInterception(true)
  page.on("request", (request) => {
    if (request.isInterceptResolutionHandled()) {
      return undefined
    }
    const media = blockMedia && ["image", "media", "font"].includes(request.resourceType())
    const mainDocument = request.isNavigationRequest() && request.frame() === page.mainFrame()
    const ad = clean === "complete" && !mainDocument && (blocker?.blocks(request) ?? isBlockedHost(request.url()))
    return media || ad ? request.abort("blockedbyclient") : request.continue()
  })
}

export function cosmeticRules(page: Page, url: string) {
  return blockers.get(page)?.styles(url) || []
}
