/**
 * The Vite integration: run the f10 compiler over `.tsx` sources, and surface
 * its bail-outs as build warnings.
 *
 * The compiler consumes all JSX and leaves the file as plain JS (still with TS
 * annotations); Vite's own esbuild pass then strips the types, so no extra
 * preset is needed.
 */
import { transformAsync } from "@babel/core";
import type { Plugin } from "vite";
import f10 from "../../compiler/src/index";

interface F10Metadata {
  components: string[];
  diagnostics: { name: string; reason: string }[];
  runtimeImports: string[];
}

export default function f10Vite(): Plugin {
  return {
    name: "f10",
    enforce: "pre",
    async transform(this, code, id) {
      if (!/\.[jt]sx$/.test(id)) return null;

      const result = await transformAsync(code, {
        filename: id,
        configFile: false,
        babelrc: false,
        sourceMaps: true,
        parserOpts: { plugins: ["jsx", "typescript"] },
        plugins: [f10],
      });
      if (!result) return null;

      const meta = (result.metadata as { f10?: F10Metadata } | undefined)?.f10;
      for (const diagnostic of meta?.diagnostics ?? []) {
        this.warn(`f10 skipped ${diagnostic.name}: ${diagnostic.reason}`);
      }

      return { code: result.code ?? code, map: result.map ?? null };
    },
  };
}
