import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { once } from "node:events"
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import os from "node:os"
import path from "node:path"
import { after, before, test } from "node:test"
import { promisify } from "node:util"

import { PNG } from "pngjs"

import { resolveChrome } from "../src/browser.ts"

const execute = promisify(execFile)
const root = await mkdtemp(path.join(os.tmpdir(), "website-export-"))
const requests: string[] = []
const readTextFiles = (files: string[]) => Promise.all(files.map((file) => readFile(file, "utf8")))
const readImages = (files: string[]) => Promise.all(files.map((file) => readFile(file)))
const server = createServer(async (req, res) => {
  const route = req.url ?? "/"
  requests.push(route)
  if (route === "/ads") {
    res.setHeader("content-type", "text/html")
    res.end(`<!doctype html><body>
      <div class="fixture-offer">Cosmetic ad</div>
      <p>Keep this content</p>
      <script src="/sponsor/ad.js"></script>
      <script src="/sponsor/allowed.js"></script>
      <script src="/tracking.js"></script>
      <script src="/telemetry.js"></script>
    </body>`)
    return
  }
  if (route.endsWith(".js")) {
    res.setHeader("content-type", "text/javascript")
    res.end("document.body.append(" + JSON.stringify(route) + ")")
    return
  }
  if (req.url === "/more") {
    setTimeout(() => res.end("Last asynchronously fetched row"), 850)
    return
  }
  if (req.url === "/pending") {
    return
  }
  if (req.url === "/busy") {
    res.setHeader("content-type", "text/html")
    res.end(`<!doctype html><body>
      <div class="my-notice">Hide this notice</div>
      <details><summary>Question</summary>Collapsed answer</details>
      <p>Always available</p><p id="clock"></p>
      <script>
        alert("Continue")
        fetch("/pending")
        setInterval(() => document.getElementById("clock").textContent = Date.now(), 50)
      </script>
    </body>`)
    return
  }
  if (req.url === "/batch") {
    setTimeout(() => res.end("Done"), 110)
    return
  }
  if (req.url === "/loading") {
    res.setHeader("content-type", "text/html")
    res.end(`<!doctype html><body style="height: 2800px; margin: 0">
      <main data-index="0">Batch 0</main>
      <script>
        const row = document.querySelector("main")
        window.addEventListener("scroll", async () => {
          const index = Number(row.dataset.index) + 1
          row.dataset.index = index
          row.textContent = ""
          await fetch("/batch")
          if (row.dataset.index === String(index)) row.textContent = "Batch " + index
        })
      </script>
    </body>`)
    return
  }
  if (req.url === "/delayed") {
    res.setHeader("content-type", "text/html")
    res.end(`<!doctype html><main style="height:2500px">First</main><script>
      window.addEventListener("scroll", async () => {
        if (scrollY + innerHeight < document.body.scrollHeight || document.querySelector("p")) return
        const row = document.body.appendChild(document.createElement("p"))
        row.dataset.index = "1"
        row.textContent = await (await fetch("/more")).text()
      })
    </script>`)
    return
  }
  if (req.url === "/large") {
    res.setHeader("content-type", "text/html")
    res.end(`<!doctype html><main></main><script>
      document.querySelector("main").innerHTML = Array.from({length: 30000}, (_, i) =>
        "<p>Endpoint " + i + " <strong>Parameter</strong> <code>value=" + i + "</code> A paragraph of generated API documentation.</p>"
      ).join("")
    </script>`)
    return
  }
  if (req.url === "/docs/image.svg?doubleclick.net") {
    res.writeHead(200, { "content-type": "image/svg+xml" })
    res.end('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>')
    return
  }
  const fixtures: Record<string, string> = { "/docs/start": "basic", "/long": "long", "/virtual": "virtual", "/virtual?unkeyed": "virtual", "/pixels": "pixels", "/pixels?nested": "pixels" }
  const fixture = fixtures[route]
  if (!fixture) {
    res.writeHead(404)
    res.end("missing")
    return
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
  res.end(await readFile(new URL("./fixtures/" + fixture + ".html", import.meta.url)))
})

let origin: string
let chrome: string
before(async () => {
  // Prove the action executable works alone, outside the source tree and node_modules
  await cp(new URL("../dist/index.js", import.meta.url), path.join(root, "dist/index.js"))
  // Keep the test suite independent of external downloads and changing third-party rules
  const cache = path.join(root, "website-export-action")
  await mkdir(cache)
  await writeFile(path.join(cache, "easylist.txt"), "[Adblock Plus 2.0]\n/sponsor/$script\n@@/sponsor/allowed.js$script\n##.fixture-offer\n")
  await writeFile(path.join(cache, "easyprivacy.txt"), "[Adblock Plus 1.1]\n/tracking.js$script\n")
  await writeFile(path.join(cache, "hagezi-light.txt"), "[Adblock Plus]\n/telemetry.js$script\n")
  chrome = await resolveChrome()
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  origin = "http://127.0.0.1:" + address.port
})

after(async () => {
  server.close()
  await rm(root, { recursive: true, force: true })
})

type CaptureSettings = { fail?: RegExp; cli?: boolean; executable?: string; conflict?: boolean; smallHeap?: boolean; minimal?: boolean }
async function capture(route: string, inputs: Record<string, string>, { fail, cli, executable = chrome, conflict, smallHeap, minimal }: CaptureSettings = {}) {
  const workspace = await mkdtemp(path.join(root, "case-"))
  const output = path.join(workspace, "outputs")
  const env: NodeJS.ProcessEnv = { ...process.env, CHROME_PATH: executable, GITHUB_WORKSPACE: workspace, RUNNER_TEMP: root }
  for (const key of Object.keys(env)) {
    if (key.startsWith("INPUT_") || key === "GITHUB_ACTIONS" || key === "GITHUB_OUTPUT") {
      delete env[key]
    }
  }
  const args = smallHeap ? ["--max-old-space-size=96", "dist/index.js"] : ["dist/index.js"]
  if (conflict) {
    await writeFile(path.join(workspace, "test.md"), "sentinel")
    await mkdir(path.join(workspace, "test.txt"))
  }
  const values = { webpage: origin + route, ...(minimal ? {} : { name: "test", timeout: "30" }), ...inputs }
  if (cli) {
    for (const [key, value] of Object.entries(values)) {
      args.push("--" + key, value)
    }
  } else {
    env.GITHUB_OUTPUT = output
    await writeFile(output, "")
    for (const [key, value] of Object.entries(values)) {
      env["INPUT_" + key.toUpperCase()] = value
    }
  }

  const result = execute(process.execPath, args, { cwd: root, env, timeout: 45000 })
  if (fail) {
    await assert.rejects(result, (error) => {
      assert.ok(error instanceof Error && "code" in error && "stdout" in error && typeof error.stdout === "string")
      assert.equal(error.code, 1, error.message)
      assert.match(error.stdout, fail)
      return true
    })
    if (conflict) {
      assert.equal(await readFile(path.join(workspace, "test.md"), "utf8"), "sentinel")
    }
    assert.deepEqual((await readdir(workspace)).toSorted(), conflict ? ["outputs", "test.md", "test.txt"] : ["outputs"])
    assert.equal(await readFile(output, "utf8"), "")
    return { workspace, stdout: "", files: [] as string[] }
  }
  const { stdout } = await result
  assert.ok(!(await readdir(workspace)).some((file) => file.startsWith(".capture-")))
  if (cli) {
    return { workspace, stdout, files: [] as string[] }
  }
  const content = await readFile(output, "utf8")
  const outputs = Object.fromEntries([...content.matchAll(/^(\w+)<<(\S+)\r?\n([\s\S]*?)\r?\n\2\r?$/gm)].map(([, key, , value]) => [key, value]))
  assert.ok(outputs.paths)
  const files: string[] = outputs.paths.split("\n")
  assert.equal(outputs.name, path.basename(files[0]!))
  assert.equal(outputs.path, files[0]!)
  for (const file of files) {
    assert.equal(path.dirname(file), path.join(workspace, inputs["output-dir"] || ""))
  }
  return { workspace, files, stdout }
}

void test("all formats share a single visit to a page without a main landmark", async () => {
  const { files } = await capture("/docs/start", { format: "raw, md, txt, pdf, png, jpeg, webp, jpg", clean: "complete", "wait-for": "#loaded", "output-dir": "saved/docs" })
  assert.deepEqual(
    files.map((file) => path.basename(file)),
    ["mhtml", "html", "md", "txt", "pdf", "png", "jpg", "webp"].map((ext) => "test." + ext),
  )
  assert.equal(requests.filter((url) => url === "/docs/start").length, 1)
  assert.ok(requests.includes("/docs/image.svg?doubleclick.net"))
  assert.ok(!requests.some((url) => url.includes("unwanted") || url.includes("api/intro")))
  const [mhtml, html, md, txt, pdf, png, jpg, webp] = await Promise.all(files.map((file) => readFile(file)))
  assert.ok(mhtml && html && md && txt && pdf && png && jpg && webp)
  assert.match(mhtml.toString(), /multipart\/related/)
  assert.match(mhtml.toString(), /Content-Type: image\/svg\+xml/i)
  assert.ok(html.toString().includes('<base href="' + origin + '/docs/start">'))
  assert.doesNotMatch(html.toString(), /<script/i)
  assert.match(md.toString(), /# Guide/)
  assert.ok(md.toString().includes("[Read more](" + origin + "/docs/api/intro)"))
  assert.ok(md.toString().includes("![sample](" + origin + "/docs/image.svg?doubleclick.net)"))
  assert.ok(md.toString().includes("```js\nconst a = 1 < 2\n```"))
  for (const text of [txt.toString(), md.toString()]) {
    assert.match(text, /This banner is part of the article/)
    assert.match(text, /Asynchronous content/)
    assert.match(text, /First answer/)
    assert.match(text, /Second answer/)
    assert.equal(text.match(/Clicked once/g)?.length, 1)
    assert.doesNotMatch(text, /Consent prompt|Ad slot|wrong choice|setInterval/)
  }
  assert.equal(pdf.toString("ascii", 0, 5), "%PDF-")
  assert.equal(png.readUInt32BE(16), 1366)
  assert.equal(png.readUInt32BE(20), 900)
  assert.equal(jpg.readUInt16BE(0), 0xffd8)
  assert.equal(webp.toString("ascii", 8, 12), "WEBP")
})

void test("complete mode applies cached network and cosmetic rules and respects exceptions", async () => {
  const previous = requests.length
  const { files } = await capture("/ads", { format: "md,txt", clean: "complete" })
  const urls = new Set(requests.slice(previous))
  assert.ok(urls.has("/sponsor/allowed.js"))
  for (const blocked of ["/sponsor/ad.js", "/tracking.js", "/telemetry.js"]) {
    assert.ok(!urls.has(blocked), blocked)
  }
  for (const text of await readTextFiles(files)) {
    assert.match(text, /Keep this content/)
    assert.match(text, /allowed\.js/)
    assert.doesNotMatch(text, /Cosmetic ad/)
  }
})

void test("a growing nested document prints every page and every screenshot tile, through its last row", async () => {
  const { files, stdout } = await capture("/long", { format: "png,pdf,md,txt", width: "640", height: "1024", "scroll-delay": "20" })
  assert.match(stdout, /document capture/)
  assert.equal(files.length, 8)
  const images = await readImages(files.slice(0, 5))
  for (const [i, image] of images.entries()) {
    assert.equal(path.basename(files[i]!), "test-000" + (i + 1) + ".png")
    const { width, height, data } = PNG.sync.read(image)
    assert.equal(width, 640)
    assert.equal(height, i === 4 ? 4096 : 8192)
    for (let y = 0; y < height; y++) {
      const expected = 1 + 8 * i + Math.floor(y / 1024)
      assert.equal(data[4 * (width * y + width - 1)], expected, "Wrong pixel on tile " + (i + 1) + ", row " + y)
    }
  }
  assert.equal((await readFile(files[5]!, "latin1")).match(/\/Type\s*\/Page\b/g)?.length, 36)
  for (const text of await readTextFiles(files.slice(6))) {
    assert.equal(text.match(/Section \d+/g)?.length, 36)
    assert.match(text, /Answer 36/)
  }
})

void test("recording virtualized blocks keeps all 2,000 rows exactly once even as the same 32 elements are recycled", async () => {
  const { files } = await capture("/virtual", { format: "md,txt", height: "1024", "scroll-delay": "0", "scroll-container": "#panel", "block-selector": "p[data-index]" })
  const expected = Array.from({ length: 2000 }, (_, i) => "Record " + i)
  for (const text of await readTextFiles(files)) {
    const lines = text.split("\n").filter(Boolean)
    assert.equal(lines.length, expected.length)
    assert.deepEqual(lines, expected)
  }
})

void test("the local CLI can disable expansion, scrolling and cleanup and block heavy requests", async () => {
  const previous = requests.length
  const { workspace, stdout } = await capture("/docs/start", { format: "txt", clean: "off", expand: "false", "block-media": "true", "max-scroll-steps": "0" }, { cli: true })
  const file = path.join(workspace, "test.txt")
  assert.ok(stdout.includes(file))
  const text = await readFile(file, "utf8")
  assert.match(text, /Consent prompt/)
  assert.match(text, /Ad slot/)
  assert.doesNotMatch(text, /First answer|Clicked once/)
  assert.ok(!requests.slice(previous).includes("/docs/image.svg?doubleclick.net"))
})

for (const nested of [true, false]) {
  void test("virtualized " + (nested ? "panel" : "window") + " strips join without gaps, repeated bars or recurring dialogs", async () => {
    const inputs = { format: nested ? "png,pdf,jpg,webp,md,html" : "png", width: "640", height: "513", "tile-height": "1601", "scroll-delay": "0" }
    const { files, stdout } = await capture(nested ? "/pixels?nested" : "/pixels", inputs)
    assert.match(stdout, /virtualized capture/)
    assert.equal(files.length, nested ? 15 : 4)
    let rows = 0
    for (const image of await readImages(files.slice(0, 4))) {
      const { width, height, data } = PNG.sync.read(image)
      assert.equal(width, nested ? 537 : 640)
      assert.equal(height, Math.min(1601, 5697 - rows))
      for (let y = 0; y < height; y++) {
        const pixel: number = 4 * (width * y + width - 1)
        assert.equal(data[pixel], 1 + Math.floor(rows / 27), "Unexpected pixel in row " + rows)
        rows++
      }
    }
    assert.equal(rows, 5697)
    if (!nested) {
      return
    }
    const pdf = await readFile(files[4]!, "latin1")
    assert.equal(pdf.match(/\/Type\s*\/Page\b/g)?.length, 4)
    assert.equal(pdf.match(/\/Subtype\s*\/Image\b/g)?.length, 4)
    assert.equal((await readFile(files[5]!)).readUInt16BE(0), 0xffd8)
    assert.equal((await readFile(files[9]!)).toString("ascii", 8, 12), "WEBP")
    for (const text of await readTextFiles(files.slice(13))) {
      assert.deepEqual(
        text.match(/Row \d+/g),
        Array.from({ length: 211 }, (_, i) => "Row " + i),
      )
      assert.doesNotMatch(text, /position:|<script/)
    }
  })
}

void test("missing Chrome fails clearly without leaving a temporary directory", async () => {
  await capture("/docs/start", { format: "md" }, { fail: /CHROME_PATH/, executable: path.join(root, "missing") })
})

void test("HTTP errors never become successful snapshots", async () => {
  await capture("/missing", { format: "pdf" }, { fail: /HTTP 404/ })
})

void test("an unreachable wait condition has a deadline", async () => {
  await capture("/docs/start", { format: "txt", "wait-for": "#absent", timeout: "1" }, { fail: /timed out|timeout/i })
})

void test("running out of scroll steps discards partially recorded text and publishes no outputs", async () => {
  await capture("/long", { format: "txt", "block-selector": "[data-block-id]", "max-scroll-steps": "1" }, { fail: /max-scroll-steps/ })
})

void test("a later destination conflict leaves a previous export untouched", async () => {
  await capture("/docs/start", { format: "md,txt" }, { conflict: true, fail: /non-file destination/ })
})

void test("a single virtualized tile keeps the base name and internal PDF images stay private", async () => {
  const { files } = await capture("/docs/start", { format: "pdf,png", virtualized: "true", expand: "false" })
  assert.deepEqual(
    files.map((file) => path.basename(file)),
    ["test.pdf", "test.png"],
  )
  assert.deepEqual((await readdir(path.dirname(files[0]!))).toSorted(), ["outputs", "test.pdf", "test.png"])
  assert.match(await readFile(files[0]!, "latin1"), /\/Subtype\s*\/Image\b/)
})

void test("a late content request can populate an initially empty row", async () => {
  const { files } = await capture("/delayed", { format: "txt", "block-selector": "main, p", "scroll-delay": "0" })
  assert.match(await readFile(files[0]!, "utf8"), /Last asynchronously fetched row/)
})

void test("recycled rows have time to load between scrolls", async () => {
  const { files } = await capture("/loading", { format: "txt", "block-selector": "main", "scroll-delay": "0", height: "500" })
  assert.deepEqual(
    (await readFile(files[0]!, "utf8")).trim().split("\n"),
    Array.from({ length: 7 }, (_, i) => "Batch " + i),
  )
})

void test("an alert, continuous changes and a never-ending request do not hang capture", async () => {
  const { files } = await capture("/busy", { format: "md,txt", hide: ".my-notice", expand: "false", timeout: "10" })
  for (const text of await readTextFiles(files)) {
    assert.match(text, /Always available/)
    assert.match(text, /Question/)
    assert.doesNotMatch(text, /Collapsed answer|Hide this notice/)
  }
})

void test("Markdown can process 30,000 documentation blocks in a 96 MiB Node heap", async () => {
  const { files } = await capture("/large", { format: "md", "max-scroll-steps": "0", "block-media": "true" }, { smallHeap: true })
  const md = await readFile(files[0]!, "utf8")
  const numbers = [...md.matchAll(/Endpoint (\d+)/g)].map((match) => Number(match[1]))
  assert.equal(numbers.length, 30000)
  assert.ok(numbers.every((number, i) => number === i))
  assert.match(md, /\*\*Parameter\*\* `value=29999`/)
})

for (const suffix of ["", "?unkeyed"]) {
  void test("automatic detection records every row of a " + (suffix ? "positioned" : "keyed") + " list using only URL and format", async () => {
    const { files, stdout } = await capture("/virtual" + suffix, { format: "md,txt,html" }, { minimal: true })
    assert.match(stdout, /div#panel, virtualized capture/)
    for (const text of await readTextFiles(files)) {
      const rows = text.match(/Record \d+/g)
      assert.equal(rows?.length, 2000)
      assert.ok(rows.every((line, i) => line === "Record " + i))
    }
  })
}
