import { build } from "esbuild";
import { mkdirSync } from "node:fs";

mkdirSync("playground", { recursive: true });

await build({
  entryPoints: ["playground/main.js"],
  bundle: true,
  format: "esm",
  target: ["es2020"],
  platform: "browser",
  outfile: "playground/bundle.js",
  sourcemap: true,
  logLevel: "info",
});
