import { constants } from "node:fs"
import { access, stat } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { Browser, ChromeReleaseChannel, computeSystemExecutablePath, install } from "@puppeteer/browsers"
import { launch } from "puppeteer-core"
import { PUPPETEER_REVISIONS } from "puppeteer-core/internal/revisions.js"

import type { Options } from "./options.ts"

export async function resolveChrome(env = process.env) {
  if (env.CHROME_PATH) {
    const executable = path.resolve(env.CHROME_PATH)
    try {
      await access(executable, constants.X_OK)
      if ((await stat(executable)).isFile()) {
        return executable
      }
    } catch {
      // An explicit override should never silently trigger a download
    }
    throw new Error("CHROME_PATH must point to an executable Chrome or Chromium file")
  }

  try {
    return computeSystemExecutablePath({ browser: Browser.CHROME, channel: ChromeReleaseChannel.STABLE })
  } catch {
    // The pinned revision lets the installer reuse its cache without a version lookup
    const cacheDir = env.PUPPETEER_CACHE_DIR || path.join(env.RUNNER_TEMP || path.join(os.homedir(), ".cache"), "puppeteer")
    const buildId = PUPPETEER_REVISIONS.chrome
    console.info("No system Chrome found. Looking for Chrome for Testing " + buildId + " in cache and downloading if needed.")
    const installed = await install({ browser: Browser.CHROME, buildId, cacheDir, retry: 2 })
    return installed.executablePath
  }
}

export async function launchBrowser(options: Options) {
  return launch({
    executablePath: await resolveChrome(),
    headless: true,
    pipe: true,
    defaultViewport: { width: options.width, height: options.height },
    protocolTimeout: options.timeout,
    args: ["--disable-dev-shm-usage", "--hide-scrollbars"],
  })
}
