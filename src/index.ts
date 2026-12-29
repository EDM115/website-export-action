import { lstat, mkdtemp, rename, rm } from "node:fs/promises"
import path from "node:path"

import * as core from "@actions/core"

import { launchBrowser } from "./browser.ts"
import { exportPage } from "./export.ts"
import { outputDirectory } from "./name.ts"
import { cliInputs, readOptions, type Options } from "./options.ts"

async function capture(options: Options, directory: string) {
  const browser = await launchBrowser(options)
  let timer: NodeJS.Timeout | undefined
  try {
    const page = await browser.newPage()
    core.info("Capturing with " + (await browser.version()))
    const failure = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Capture timed out after " + options.timeout / 1000 + " seconds. Check wait-for, reduce media or increase timeout.")), options.timeout)
      page.once("error", (error) => reject(new Error("Chrome could not render the page. Try block-media or a text export. " + error.message)))
    })
    return await Promise.race([exportPage(page, options, directory), failure])
  } finally {
    clearTimeout(timer)
    await browser.close()
  }
}

async function run() {
  if (process.argv[2] === "--help" || process.argv[2] === "-h") {
    console.log("Usage: node dist/index.js --webpage <url> --format <pdf,png,jpg,webp,md,txt,html,mhtml,raw> [--name <stem>] [--output-dir <dir>]")
    console.log("Use action.yml input names as flags. For example, --virtualized true --scroll-container main. See README.md for all options.")
    return
  }
  const options = readOptions(process.argv.length > 2 ? cliInputs(process.argv.slice(2)) : core.getInput)
  const directory = await outputDirectory(process.env.GITHUB_WORKSPACE || process.cwd(), options.directory)
  const temporary = await mkdtemp(path.join(directory, ".capture-"))
  try {
    const names = await capture(options, temporary)
    const paths = names.map((name) => path.join(directory, name))
    // Detect a conflicting directory or symlink before replacing any existing exports
    await Promise.all(
      paths.map(async (file) => {
        try {
          if (!(await lstat(file)).isFile()) {
            throw new Error("Cannot replace a non-file destination at " + file)
          }
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
            throw error
          }
        }
      }),
    )
    for (const file of paths) {
      // oxlint-disable-next-line no-await-in-loop -- Stop on the first failure before cleaning up the staging directory
      await rename(path.join(temporary, path.basename(file)), file)
    }
    if (process.env.GITHUB_OUTPUT || process.env.GITHUB_ACTIONS) {
      core.setOutput("name", names[0])
      core.setOutput("path", paths[0])
      core.setOutput("paths", paths.join("\n"))
    }
    core.info(paths.join("\n"))
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}

run().catch((error) => core.setFailed(error.message || String(error)))
