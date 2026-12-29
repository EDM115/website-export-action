import { parseArgs } from "node:util"

import { deriveName, validateName } from "./name.ts"

const supportedFormats = ["pdf", "png", "jpg", "webp", "md", "txt", "mhtml", "html"] as const
export type Format = (typeof supportedFormats)[number]
export type ImageFormat = Extract<Format, "jpg" | "png" | "webp">
export type Options = ReturnType<typeof readOptions>
export type CaptureOptions = Omit<Options, "virtualized"> & { virtualized: boolean; rowKey?: string }

export function cliInputs(args: string[]) {
  const keys = ["webpage", "format", "name", "output-dir", "clean", "hide", "expand", "block-media", "wait-for", "scroll-container", "virtualized", "block-selector", "max-scroll-steps", "scroll-delay", "timeout", "width", "height", "tile-height", "quality"]
  const options = Object.fromEntries(keys.map((key) => [key, { type: "string" as const }]))
  const { values } = parseArgs({ args, options })
  return (key: string) => (values[key] ?? "").trim()
}

function parseFormats(input: string) {
  const result = new Set<Format>()
  for (const item of input.toLowerCase().split(",")) {
    const format = item.trim()
    if (format === "raw") {
      result.add("mhtml")
      result.add("html")
    } else if (format === "jpeg") {
      result.add("jpg")
    } else {
      const match = supportedFormats.find((value) => value === format)
      if (!match) {
        throw new Error("Expected format to be a comma-separated list of " + supportedFormats.join(", ") + ", raw or jpeg")
      }
      result.add(match)
    }
  }
  return [...result]
}

export function readOptions(get: (key: string) => string) {
  function number(key: string, fallback: number, min: number, max: number) {
    const value = get(key) || String(fallback)
    if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
      throw new Error(key + " must be an integer from " + min + " to " + max)
    }
    return Number(value)
  }

  function choice<T extends string>(key: string, fallback: T, choices: readonly T[]): T {
    const input = (get(key) || fallback).toLowerCase()
    const value = choices.find((candidate) => candidate === input)
    if (value === undefined) {
      throw new Error(key + " must be one of " + choices.join(", "))
    }
    return value
  }

  const webpage = get("webpage")
  const url = URL.parse(webpage)
  if (!url || !/^https?:\/\//i.test(webpage) || url.username || url.password) {
    throw new Error("webpage must be an absolute HTTP or HTTPS URL without embedded credentials")
  }

  const formats = parseFormats(get("format"))
  const blockSelector = get("block-selector")
  const mode = choice("virtualized", "auto", ["auto", "true", "false"])
  const virtualized = blockSelector ? "true" : mode
  if (virtualized === "true" && formats.includes("mhtml")) {
    throw new Error("Chrome can only archive the current DOM. Replace raw or mhtml with html and a block-selector for virtualized content.")
  }
  const directory = get("output-dir") || "."
  return {
    url: url.href,
    formats,
    baseName: validateName(get("name") || deriveName(url), "name"),
    directory: directory === "." ? [] : directory.split("/").map((part) => validateName(part, "output-dir")),
    clean: choice("clean", "banners", ["off", "banners", "complete"]),
    hide: get("hide"),
    expand: choice("expand", "true", ["true", "false"]) === "true",
    blockMedia: choice("block-media", "false", ["true", "false"]) === "true",
    waitFor: get("wait-for"),
    blockSelector,
    virtualized,
    scrollContainer: get("scroll-container"),
    maxSteps: number("max-scroll-steps", 2000, 0, 100000),
    scrollDelay: number("scroll-delay", 80, 0, 5000),
    timeout: number("timeout", 300, 1, 3600) * 1000,
    width: number("width", 1366, 320, 4096),
    height: number("height", 900, 240, 4096),
    tileHeight: number("tile-height", 8192, 256, 8192),
    quality: number("quality", 85, 1, 100),
  }
}
