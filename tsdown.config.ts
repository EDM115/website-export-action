import { readFileSync, readdirSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

import type { UserConfig } from "tsdown"

import manifest from "./package.json" with { type: "json" }

// Resolve the Unicode table through its parents in pnpm's isolated node_modules layout
const fromPDFKit = createRequire(import.meta.resolve("pdfkit"))
const fromFontkit = createRequire(fromPDFKit.resolve("fontkit"))

const config: UserConfig = {
  // Use unicode-properties' bundled table so the raster PDF writer needs no files beside index.js
  alias: { "#binary-trie": join(dirname(fromFontkit.resolve("unicode-properties")), "binaryTrie.browser.js") },
  deps: {
    // A GitHub runner executes dist directly without a dependency install
    alwaysBundle: [...Object.keys(manifest.dependencies), /^puppeteer-core\//],
    onlyBundle: false,
    // The browser installer optionally probes for proxy-agent and falls back to native Node HTTP
    neverBundle: ["proxy-agent"],
    onlyImport: ["proxy-agent"],
  },
  dts: false,
  entry: { index: "./src/index.ts" },
  exports: false,
  fixedExtension: false,
  format: ["esm"],
  minify: true,
  outputOptions: { codeSplitting: false },
  platform: "node",
  target: "node24",
  plugins: [
    {
      name: "bundled-licenses",
      generateBundle(_, bundle) {
        const notices = new Map<string, string>()
        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== "chunk") {
            continue
          }
          for (const id of chunk.moduleIds) {
            const root = id.replaceAll("\\", "/").match(/^(.+\/node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1]
            if (!root || root.startsWith("\0") || notices.has(root)) {
              continue
            }
            const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
            const files = readdirSync(root).filter((name) => /^(?:licen[cs]e|notice)(?:[.-]|$)/i.test(name))
            const text = files.map((file) => readFileSync(join(root, file), "utf8").replaceAll("\r\n", "\n").trim())
            notices.set(root, [pkg.name + "@" + pkg.version, pkg.license, pkg.homepage, ...text].filter(Boolean).join("\n"))
          }
        }
        this.emitFile({ type: "asset", fileName: "licenses.txt", source: [...notices.values()].toSorted().join("\n\n") + "\n" })
      },
    },
  ],
}

export default config
