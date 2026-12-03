/**
 * Builds the unpacked extension into dist/ (or the folder given as the first argument):
 * background.js (ES module), popup.js, popup.html, popup.css, manifest.json and icons/.
 */
import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(process.argv[2] ?? join(root, "dist"));

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const common = {
  bundle: true,
  format: "esm" as const,
  target: "chrome116",
  platform: "browser" as const,
  legalComments: "none" as const,
  logLevel: "warning" as const,
};

await build({ ...common, entryPoints: [join(root, "src/background/main.ts")], outfile: join(out, "background.js") });
await build({ ...common, entryPoints: [join(root, "src/popup/popup.ts")], outfile: join(out, "popup.js") });

cpSync(join(root, "src/popup/popup.html"), join(out, "popup.html"));
cpSync(join(root, "src/popup/popup.css"), join(out, "popup.css"));
cpSync(join(root, "manifest.json"), join(out, "manifest.json"));
cpSync(join(root, "assets/icons"), join(out, "icons"), { recursive: true });

console.log("built " + out);
