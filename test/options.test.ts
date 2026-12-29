import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"

import { parse } from "yaml"

import { resolveChrome } from "../src/browser.ts"
import { imageTiles } from "../src/export.ts"
import { isBlockedHost, loadBlocker } from "../src/filters.ts"
import { outputDirectory } from "../src/name.ts"
import { cliInputs, readOptions } from "../src/options.ts"
import { markdownConverter } from "../src/text.ts"

const required: Record<string, string> = { webpage: "https://www.example.org/docs/v1/?key=secret#token", format: "raw" }
const options = (overrides: Record<string, string> = {}) => readOptions((key) => ({ ...required, ...overrides })[key] ?? "")

void test("action.yml, command line and action defaults agree", async () => {
  const action: { inputs: Record<string, { default?: string }>; outputs: object; runs: object } = parse(await readFile(new URL("../action.yml", import.meta.url), "utf8"))
  const defaults = Object.fromEntries(Object.entries(action.inputs).map(([key, spec]) => [key, spec.default ?? ""]))
  const args = Object.entries({ ...defaults, ...required }).flatMap(([key, value]) => ["--" + key, value])
  assert.deepEqual(readOptions(cliInputs(args)), options())
  assert.deepEqual(action.runs, { using: "node24", main: "dist/index.js" })
  assert.deepEqual(Object.keys(action.outputs), ["name", "path", "paths"])
  assert.throws(() => cliInputs(["--bogus", "hi"]), /Unknown option/)
})

void test("README workflow examples use supported inputs and upload every output", async () => {
  const action: { inputs: Record<string, { default?: string }>; outputs: object; runs: object } = parse(await readFile(new URL("../action.yml", import.meta.url), "utf8"))
  const docs = await readFile(new URL("../README.md", import.meta.url), "utf8")
  const examples = [...docs.matchAll(/```yaml\n([\s\S]*?)\n```/g)].map(([, source]) => parse(source!))
  const [capture, upload] = examples[0].jobs.export.steps
  assert.equal(upload.with.path, "${{ steps." + capture.id + ".outputs.paths }}")
  for (const example of [capture, ...examples.slice(1)]) {
    for (const key of Object.keys(example.with)) {
      assert.ok(key in action.inputs, key)
    }
    readOptions((key) => String(example.with[key] ?? ""))
  }
})

void test("formats keep the requested order, normalize jpeg, expand raw and deduplicate", () => {
  assert.deepEqual(options({ format: "JPEG, md, RAW, jpg, mhtml, html, txt, PNG, webp, pdf" }).formats, ["jpg", "md", "mhtml", "html", "txt", "png", "webp", "pdf"])
  assert.deepEqual(options().formats, ["mhtml", "html"])
  assert.equal(options().baseName, "example.org_docs_v1_q")
  assert.equal(options({ webpage: "https://example.org/" + "a".repeat(900) }).baseName.length, 170)
  assert.equal(options({ name: "Résumé 1.0" }).baseName, "Résumé 1.0")
  assert.deepEqual(options({ "output-dir": "saved/docs" }).directory, ["saved", "docs"])
})

void test("invalid inputs fail before launching Chrome", () => {
  const invalid = {
    webpage: ["", "ftp://example.com", "//example.com", "https://me:password@example.org/", "javascript:alert(1)", "file:///tmp/fixture"],
    format: ["", "pdf,", "zip", "md image"],
    name: ["..", ".git", "../secret", "/dev/null", "C:\\bad", "NUL", "a?", "con.txt", "a.", "a\nb", "a".repeat(181)],
    "output-dir": ["../tmp", "/tmp", "a//b", "docs/../secret", ".git/refs", "c:\\evil", "stuff/[abc]"],
    clean: ["all"],
    expand: ["yes"],
    "block-media": ["on"],
    width: ["-1", "4097", "1e3"],
    height: ["20.0"],
    timeout: ["0", "infinity"],
    quality: ["0", "101"],
    "max-scroll-steps": ["-1"],
    "scroll-delay": ["5001"],
    "tile-height": ["8193"],
  }
  for (const [key, values] of Object.entries(invalid)) {
    for (const value of values) {
      assert.throws(() => options({ [key]: value }), new RegExp(key), key + " accepted " + value)
    }
  }
  assert.throws(() => options({ "block-selector": ".row" }), /raw or mhtml/)
  assert.equal(options({ format: "md" }).virtualized, "auto")
  assert.equal(options({ virtualized: "true", format: "md" }).virtualized, "true")
  assert.equal(options({ "block-selector": ".row", format: "pdf,md,png,html" }).virtualized, "true")
  assert.equal(options({ "max-scroll-steps": "0", "scroll-delay": "0", expand: "False" }).expand, false)
})

void test("an existing symlink cannot redirect a nested output directory", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "export-path-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(path.join(root, "other"))
  await symlink(path.join(root, "other"), path.join(root, "link"), "junction")
  await assert.rejects(outputDirectory(root, ["link", "child"]), /symlink/)
  await assert.rejects(resolveChrome({ CHROME_PATH: root }), /CHROME_PATH/)
})

void test("tracker checks match domains, never paths, query strings or similar hostnames", () => {
  for (const host of ["doubleclick.net", "x.doubleclick.net", "a.GOOGLE-ANALYTICS.com."]) {
    assert.ok(isBlockedHost("https://" + host + "/"))
  }
  for (const url of ["https://notdoubleclick.net/", "https://site.test/?a=doubleclick.net", "https://doubleclick.net.site.test", "data:,doubleclick.net"]) {
    assert.equal(isBlockedHost(url), false)
  }
})

void test("offline filtering keeps the last good list and works without any cached data", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "export-filters-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Offline")
  })
  const warnings = t.mock.method(console, "warn", () => {})
  assert.equal(await loadBlocker(root), undefined)
  assert.equal(fetch.mock.callCount(), 3)
  assert.equal(warnings.mock.callCount(), 3)
  const directory = path.join(root, "website-export-action")
  await mkdir(directory)
  const file = path.join(directory, "easylist.txt")
  await writeFile(file, "[Adblock Plus 2.0]\n##.cached-ad\n")
  await utimes(file, 0, 0)
  const blocker = await loadBlocker(root)
  assert.match(blocker?.styles("https://example.com").join("") ?? "", /cached-ad/)
  assert.equal(fetch.mock.callCount(), 6)
})

void test("image tiles cover the full page in reading order and have bounded area", () => {
  assert.deepEqual([...imageTiles(1366, 900, 8192)], [{ suffix: "", clip: { x: 0, y: 0, width: 1366, height: 900 } }])
  const tiles = [...imageTiles(4590, 9001, 8192)]
  assert.equal(tiles.length, 6)
  assert.deepEqual(tiles.at(-1), { suffix: "-0006", clip: { x: 4096, y: 8192, width: 494, height: 809 } })
  assert.ok(tiles.every(({ clip }) => clip.width * clip.height <= 16 * 1024 * 1024))
  assert.equal(
    tiles.reduce((area, { clip }) => area + clip.width * clip.height, 0),
    4590 * 9001,
  )
})

void test("Markdown keeps tables, whitespace and fences inside code samples", () => {
  const converter = markdownConverter()
  const md = converter.turndown('<pre><code class="language-js">  a &lt; b\n```\n</code></pre><table><tr><td>A</td></tr></table><pre>  raw</pre>')
  assert.ok(md.includes("````js\n  a < b\n```\n````"))
  assert.match(md, /<table>.*<td>A<\/td>.*<\/table>/)
  assert.ok(md.includes("```\n  raw\n```"))
})
