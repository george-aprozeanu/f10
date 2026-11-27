/**
 * Dump a module as the dev server serves it (post-f10-compile, post-esbuild) so
 * you can read the compiler's output without the bundler's minification.
 *
 *   node scripts/dump-module.mjs <url> <outfile>
 */
import { writeFileSync } from "node:fs";

const [url, out] = process.argv.slice(2);
if (!url || !out) {
  console.error("usage: node scripts/dump-module.mjs <url> <outfile>");
  process.exit(1);
}

const response = await fetch(url);
if (!response.ok) {
  console.error(`fetch failed: ${response.status} ${response.statusText}`);
  process.exit(1);
}

const text = await response.text();
writeFileSync(out, text);
console.log(`wrote ${out} (${text.length} bytes)`);
