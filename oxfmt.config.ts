import type { OxfmtConfig } from "oxfmt"

const config: OxfmtConfig = {
  ignorePatterns: ["**/dist/", "pnpm-lock.yaml", ".github/", "README.md"],
  printWidth: 320,
  semi: false,
  sortImports: true,
  sortPackageJson: false,
}

export default config
