import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { index: "src/cli/index.ts" },
  format: "esm",
  platform: "node",
  target: "node22",
  outDir: "dist",
  clean: true,
  dts: false,
  fixedExtension: false,
  banner: { js: "#!/usr/bin/env node" },
});
