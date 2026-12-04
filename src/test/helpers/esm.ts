import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

/* tsc compiles src/test to CommonJS, and in that output a plain `import(x)` becomes `require(x)`, which cannot load a
   .mjs file. Building the call with `new Function` keeps it a native dynamic import. */
const nativeImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<any>;

/** Import a repo-relative ES module (an .mjs outside src/) from a test. */
export function importEsm(rel: string): Promise<any> {
  return nativeImport(pathToFileURL(path.join(__dirname, '..', '..', '..', rel)).href);
}
