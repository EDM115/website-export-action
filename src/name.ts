import { lstat, mkdir } from "node:fs/promises"
import path from "node:path"

const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i

export function deriveName(url: URL) {
  const host = url.host.replace(/^www\./, "")
  const slug = url.pathname.replace(/\/+/g, "_").replace(/^_+|_+$/g, "")
  const stem = [host, slug]
    .filter(Boolean)
    .join("_")
    .replace(/[^a-z0-9._-]+/gi, "-")
    .replace(/-+/g, "-")
  const name = stem.replace(/^\.+/, "").slice(0, 170).replace(/\.+$/, "") || "capture"
  return (reserved.test(name) ? "_" : "") + name + (url.search ? "_q" : "")
}

export function validateName(value: string, input: string) {
  if (!/^[\p{L}\p{N}_-][\p{L}\p{M}\p{N} ._-]*$/u.test(value) || /[. ]$/.test(value) || reserved.test(value) || Buffer.byteLength(value) > 180) {
    throw new Error("Invalid " + input + ". Use a portable name up to 180 bytes with letters, numbers, spaces, dots, underscores or hyphens, without leading dots or trailing dots/spaces.")
  }
  return value
}

export async function outputDirectory(workspace: string, parts: string[]) {
  let directory = path.resolve(workspace)
  /* oxlint-disable no-await-in-loop -- Verify each parent before creating anything below it */
  for (const part of parts) {
    directory = path.join(directory, part)
    try {
      await mkdir(directory)
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) {
        throw error
      }
      if (!(await lstat(directory)).isDirectory()) {
        throw new Error("output-dir must contain only real directories, without symlinks", { cause: error })
      }
    }
  }
  /* oxlint-enable no-await-in-loop */
  return directory
}
