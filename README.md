<div align="center">

<img src="./logo.svg" alt="" width="128" height="128" />

# Website Export Action
Save a rendered webpage as PDF, Markdown, plain text, HTML, MHTML, PNG, JPEG or WebP. One Chrome session can produce several formats from the same visit. Use it as a GitHub Action or run the bundled JavaScript locally.

</div>

## Run locally
From a checkout with the generated `dist/` files, run the following command with Node.js 24 and a recent Chrome installation. It uses no Actions minutes and requires no package installation.
```zsh
node dist/index.js --webpage 'https://example.com/' --format md,pdf,png
```

The command prints the absolute paths of the files it writes. Every [action input](#inputs) is also a flag. Pass explicit values for booleans, for example `--expand false`. Run `node dist/index.js --help` for a reminder.  
For a very large documentation page, start with `--format md,txt --block-media true`. This skips images, media and fonts while retaining ordinary links and image URLs in Markdown. When the entire page is already in the DOM, `--max-scroll-steps 0` also skips the scrolling pass.

## Use in a workflow
This manually triggered workflow exports a single public page and uploads every resulting file. It needs no checkout, setup-node step or token permissions. The `@v1` reference requires the major release tag. You can also pin a reviewed release commit.
```yaml
name: Export documentation
on:
  workflow_dispatch:

permissions: {}

jobs:
  export:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - name: Save the page
        id: export
        uses: EDM115/website-export-action@v1
        with:
          webpage: https://example.com/
          format: md,pdf,raw
          name: reference
          output-dir: exports
      - name: Upload all files
        uses: actions/upload-artifact@v7
        with:
          name: reference
          path: ${{ steps.export.outputs.paths }}
          if-no-files-found: error
```

Files stay on the runner unless a later step saves them. The `paths` output works directly with [upload-artifact](https://github.com/actions/upload-artifact#upload-using-multiple-paths-and-exclusions).

## Long and virtualized pages
Start with just `webpage` and `format`. By default, the action compares visible scroll areas, favors the main content over sidebars and samples repeating rows before and after a short scroll. It returns to the top before recording. The log shows the chosen scroll area, capture mode and any detected row selector.  
When earlier rows stay in the document, the action exports the whole page after scrolling. When it sees rows being replaced or reused, it records them during scrolling. This keeps ordinary PDFs searchable and captures virtual lists before their first rows disappear. Detection is heuristic. Keep the overrides below for unusual layouts or pages that load slowly.

### Long documents that keep earlier sections
The action looks for the main scroller, opens disclosures, scrolls in overlapping steps, then checks for more content at the bottom. A nested panel is expanded for ordinary PDF and screenshot capture. If the wrong panel moves or the site initially shows a loading screen, override the scroller and wait for an element inside the loaded content.
```yaml
with:
  webpage: https://example.com/docs
  format: md,pdf,png
  wait-for: 'main h1'
  scroll-container: '.notion-scroller'
  hide: '.floating-chat, .signup-prompt'
  max-scroll-steps: 4000
  timeout: 900
```

These selectors illustrate a Notion-style layout. Replace them with selectors from the page you are exporting. Omit `scroll-container` to use automatic detection.

### Virtual lists and recycled rows
In virtualized mode, Chrome captures each visible strip before the next scroll. The action joins only new pixels and writes bounded tiles. A nested panel is cropped to its inner rectangle so the surrounding app shell stays out of the result.  
Use `--virtualized true` to force this mode or `--virtualized false` to force an ordinary document export. When the automatic choice misses text, set `block-selector` to match **one element per logical row**. This selector takes precedence and enables virtualized mode for the whole capture. The following example matches only direct children, so a nested block is not copied twice.
```zsh
node dist/index.js --webpage 'https://example.com/docs' --format md,txt,html,png,pdf --scroll-container '.notion-scroller' --block-selector '.notion-page-content > [data-block-id]' --scroll-delay 200 --tile-height 2048 --name docs
```

The action looks for keys such as `data-block-id`, `data-index`, `data-row-key`, `aria-rowindex` and `id`. When a detected list reuses unkeyed elements, the action can use their positions inside the scroll area instead. That works best with stable row heights. With a manual selector, choose rows with distinct stable keys if the site recycles elements. Select just one list when several lists reuse the same keys.  
Virtual capture follows one vertical scroll area. Its visible width must stay constant and the panel must fit inside the viewport. Increase `width` or `height` if needed. If rows load slowly, increase `scroll-delay` or use `wait-for` to target the first populated row. Content that changes after it has already been saved cannot be recovered automatically.

## Formats
Use a comma-separated list in the order you want. Format names are case-insensitive. Repeating a format does not create another copy.

| Format | Output |
| --- | --- |
| `pdf` | Chrome print output with backgrounds and the page's print CSS. In virtualized mode, each stitched JPEG tile becomes a PDF page. These pages have no selectable text, so include `md` or `txt` for search. |
| `png`, `jpg`, `jpeg`, `webp` | Full-document screenshots or stitched views of a virtual list. `jpeg` is an alias for `jpg`. Large captures are split as described below. |
| `md` | Markdown with absolute links, fenced code blocks and HTML tables. |
| `txt` | Plain text from rendered page content or the selected rows. |
| `html` | A DOM snapshot with scripts removed and a base URL for relative assets. Virtualized mode writes simplified row markup in reading order, without the app shell or positioning styles. |
| `mhtml` | A Chrome archive of the current document and resources Chrome captured. This is the best starting point for offline viewing. Some media and dynamic features may be missing. |
| `raw` | Both `mhtml` and `html`, in that order. |

### Offline viewing and image tiles
HTML may still load live resources. Chrome cannot archive rows the page already discarded, so `mhtml` and `raw` are rejected in virtualized mode.  
A single image is named `reference.png`. Larger images become `reference-0001.png`, `reference-0002.png` and so on. Each tile is at most 4,096 pixels wide, `tile-height` pixels high and 16,777,216 pixels in area. Wide documents are captured left to right, then top to bottom. Virtualized mode records the visible width only. Use `paths` to collect all tiles.

## Inputs
| Input | Default | Behavior |
| --- | --- | --- |
| `webpage` | Required | Absolute HTTP or HTTPS URL without embedded credentials. |
| `format` | Required | One or more [formats](#formats), separated by commas. |
| `name` | Derived from URL | Base filename without an extension. The default uses the host and path, adds `_q` for a query and omits the query values and fragment. |
| `output-dir` | `.` | Directory relative to `GITHUB_WORKSPACE` or the current directory. Use `/` between components. |
| `clean` | `banners` | `off`, `banners` or `complete`. See [cleanup](#cleanup). |
| `hide` | Empty | CSS selector or comma-separated selector list to hide, even with `clean: off`. |
| `expand` | `true` | Open `<details>` and recognized disclosure, “show more” and “load more” buttons. |
| `block-media` | `false` | Block image, media and font requests. This affects every format in the run. |
| `wait-for` | Empty | Wait for a matching visible element before processing the page. |
| `scroll-container` | Automatic | CSS selector for the element to scroll. The first match is used. |
| `virtualized` | `auto` | Detect recycling, or force virtualized capture with `true` or document capture with `false`. Setting zero scroll steps disables the detection scroll. |
| `block-selector` | Automatic | Override the CSS selector for individual rows. Implies virtualized mode. |
| `max-scroll-steps` | `2000` | 0–100000 advances. Zero skips scrolling. A positive limit reached before the bottom fails the export. |
| `scroll-delay` | `80` | 0–5000 milliseconds per advance. Even at zero, Chrome waits for rendering frames. |
| `timeout` | `300` | 1–3600 seconds for navigation, preparation and export together, starting after the tab opens. Browser setup is separate. |
| `width` | `1366` | Viewport width in CSS pixels, 320–4096. |
| `height` | `900` | Viewport height in CSS pixels, 240–4096. |
| `tile-height` | `8192` | Maximum height of an image tile or a virtualized PDF page, 256–8192 pixels. |
| `quality` | `85` | 1–100 for JPEG, WebP and virtualized PDF images. |

### File names and directories
Use letters, numbers, spaces, dots, underscores or hyphens in names and directory components. Each component is limited to 180 UTF-8 bytes. Leading dots, leading spaces, trailing dots or spaces, Windows device names, parent traversal and symlinked output directories are rejected. The action stages files in a temporary directory, checks destinations and replaces existing regular files of the same name. Choose distinct names for URLs that differ only by query or fragment.

## Outputs
| Output | Value |
| --- | --- |
| `name` | Filename of the first file, with extension. |
| `path` | Absolute path to that file. For `raw` alone this points to the MHTML archive. |
| `paths` | Newline-separated absolute paths to all files, in requested format and tile order. |

## Cleanup
`banners` hides recognized consent elements. For visual captures it also closes native popups, hides likely fixed bars and floating widgets, and returns sticky elements to their normal place in the document. The checks run again before virtualized screenshots to catch overlays created by scrolling. Both cleaning modes avoid clicking consent buttons.  
`complete` additionally uses [Ghostery's filtering engine](https://github.com/ghostery/adblocker) with [EasyList and EasyPrivacy](https://easylist.to/) and [HaGeZi Multi Light](https://github.com/hagezi/dns-blocklists#-multi-light-basic-protection). It filters subresource requests, including frames, and applies CSS hiding rules. It leaves the main navigation alone and does not execute downloaded scriptlets. The other modes do not download filter lists.  
The action checks the two EasyList subscriptions every four days and HaGeZi every eight hours. It caches the lists under `website-export-action/` in `RUNNER_TEMP`, `XDG_CACHE_HOME` or `~/.cache`, in that order. A fresh hosted runner usually starts with an empty cache. If a download fails, the action warns and reuses a stale copy where available. Built-in blocking rules cover missing lists.  
If cleanup hides something you need, try `clean: "off"` with a targeted `hide` selector. Expansion is independent, so also set `expand: false` to prevent disclosure clicks. Use trusted URLs and selectors. The page runs JavaScript and can make requests from the runner's network. Avoid untrusted workflow inputs, privileged runners and publicly uploading private or signed pages. Treat exports as untrusted web content.

## Browser setup
The action uses a fresh browser profile. It first checks `CHROME_PATH`, then looks for a system installation of stable Chrome. If neither is configured or available, it reuses or downloads the Chrome for Testing version pinned by Puppeteer. The download cache defaults to `$RUNNER_TEMP/puppeteer` on a runner or `~/.cache/puppeteer` locally. Override it with `PUPPETEER_CACHE_DIR`. An invalid explicit `CHROME_PATH` fails immediately.  
For an offline runner, point `CHROME_PATH` at the Chrome or Chromium executable. On Linux, provide Chrome's runtime libraries and a non-root account that supports Chrome's sandbox.

## Troubleshooting
The action waits briefly for DOM and network activity to settle, with bounded waits for pages that continually update. Very late changes, multiple independent scroll panels, cross-origin frame contents and closed shadow roots may require a different selector or may be unavailable to text export.

| Symptom | What to check |
| --- | --- |
| Blank shell, login page or missing first section | Use `wait-for` on real content. This action has no access to your normal browser session and cannot recover an offline site. |
| Only the last few rows are present | Check the detected mode in the log. Try `virtualized: true` and override `block-selector` for text or HTML if row selection is ambiguous. |
| Content is cut off or a popup remains | Select the actual scroll panel and hide the specific obstruction with `hide`. A larger viewport can help with nested panels. |
| Scroll limit or timeout | Confirm the page has an end. Increase both limits for long pages. Use zero scroll steps only when the desired content is already present. |
| Chrome runs out of memory | Start with `md` or `txt` and `block-media: true`. Lower `tile-height` for images. Chrome still has to render the site, and ordinary HTML, MHTML and printing can require substantial memory. |
| HTTP error | Check the URL and the runner's access. An unsuccessful navigation or HTTP error fails the step. An error screen returned with HTTP 200 can still render successfully. |

## Development and release
Use Node.js 24.11 or newer on the 24.x line and the pnpm version pinned in `package.json`. Run the following in the repository root.
```zsh
pnpm install --frozen-lockfile
pnpm check
```
`pnpm check` checks formatting with Oxfmt, runs type-aware Oxlint, typechecks with `tsrs --noEmit`, builds the Node 24 ESM action with [tsdown](https://tsdown.dev/options/dependencies) and runs the Node test suite. The TypeScript source is in `src/`. The tests and build configuration are typechecked too.  
Run `pnpm format` to apply formatting or `pnpm lint:fix` to apply safe lint fixes. Use `pnpm format:check`, `pnpm lint` and `pnpm typecheck` to run the checks individually.  
`pnpm test` uses the existing build. Browser tests serve synthetic pages on localhost, seed a small local list cache and copy only `dist/index.js` into a temporary directory. They check automatic detection, filtering, delayed loads, failures, recycled rows, tile seams, overlays and large Markdown exports. Set `CHROME_PATH` to keep browser setup offline.  
Ship the rebuilt `dist/index.js` and `dist/licenses.txt` alongside `action.yml`. The runner executes the bundle directly. For a release, point `v1.0.0` and `v1` at the same reviewed commit. When upgrading from v0.0.4, existing single-format inputs and `name` and `path` outputs still work. Use `paths` for large images and `raw`, and use `output-dir` instead of putting a path in `name`.

## License
[MIT](LICENSE)
