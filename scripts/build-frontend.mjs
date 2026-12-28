// Builds dist/ from site/ + src/ (bundled with esbuild) + site-config/.
// config.js, _headers and .well-known/ii-alternative-origins are written later by presync-frontend.mjs,
// because they need the deployed canister IDs and the target network.
import { build } from "esbuild";
import { cpSync, rmSync, mkdirSync, statSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
cpSync(join(root, "site"), dist, { recursive: true });
for (const f of ["_redirects", "404.html"]) if (existsSync(join(root, "site-config", f))) cpSync(join(root, "site-config", f), join(dist, f));
mkdirSync(join(dist, ".well-known"), { recursive: true });
cpSync(join(root, "site-config", "ic-domains"), join(dist, ".well-known", "ic-domains"));

await build({
  entryPoints: [join(root, "src", "main.js")], outfile: join(dist, "app.js"),
  bundle: true, minify: true, format: "iife", target: ["es2022"], platform: "browser",
  legalComments: "linked", sourcemap: false, define: { "process.env.NODE_ENV": '"production"', global: "globalThis" },
  logLevel: "warning",
});
// Placeholder config for plain static previews; presync overwrites it on deploy.
writeFileSync(join(dist, "config.js"), "window.THIN_CONFIG = window.THIN_CONFIG || {};\n");

let total = 0;
const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); const s = statSync(p); if (s.isDirectory()) walk(p); else { total += s.size; console.log(`${String(s.size).padStart(9)}  ${p.slice(dist.length + 1)}`); } } };
walk(dist);
console.log(`dist total: ${(total / 1024).toFixed(1)} KiB`);
