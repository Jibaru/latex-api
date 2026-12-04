import { defineConfig } from "tsdown";

/**
 * One self-contained ESM file: GitHub runs `dist/index.mjs` straight from the checkout, without
 * installing dependencies, so the SDK and fflate are bundled in. `dist/` is committed.
 */
export default defineConfig({
  entry: { index: "src/index.ts" },
  format: "esm",
  platform: "node",
  target: "node24",
  dts: false,
  clean: true,
  fixedExtension: true,
  sourcemap: false,
  deps: { alwaysBundle: [/.*/] },
});
