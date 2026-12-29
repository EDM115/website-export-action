import { oxlint as edm115Lint } from "edm115-lint"
import type { OxlintConfig } from "oxlint"

const config: OxlintConfig = {
  env: {
    browser: true,
    es2026: true,
    node: true,
  },
  extends: [edm115Lint],
  ignorePatterns: ["**/dist/", "**/node_modules/"],
  options: {
    denyWarnings: true,
    reportUnusedDisableDirectives: "error",
    typeAware: true,
  },
}

export default config
