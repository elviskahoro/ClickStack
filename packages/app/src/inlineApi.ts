import { existsSync } from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

/**
 * Loads a module of the compiled API (`packages/api/build/<name>.js`) for the
 * inlined-API deployment. The API is not bundled into the Next function, so
 * it is loaded with a native `import()`, which needs the file extension and,
 * on Vercel, may not find it through `node_modules` (workspace symlinks are
 * not part of the function). Fall back to the file in the traced build output.
 * The build is CommonJS, so the exports may sit on `.default`.
 */
// Literal specifiers on purpose: Vercel's file tracer (nft) follows them to
// include the API build *and its dependencies* in the function. A computed
// path would load fine locally but leave the function without `tslib` etc.
function importByPackage(name: 'serverless' | 'serverlessTask'): Promise<any> {
  return name === 'serverless'
    ? import(
        /* webpackIgnore: true */
        /* turbopackIgnore: true */
        '@hyperdx/api/build/serverless.js'
      )
    : import(
        /* webpackIgnore: true */
        /* turbopackIgnore: true */
        '@hyperdx/api/build/serverlessTask.js'
      );
}

export async function loadInlineApi<T = any>(
  name: 'serverless' | 'serverlessTask',
): Promise<T> {
  let mod: any;
  try {
    mod = await importByPackage(name);
  } catch (e: any) {
    if (e?.code !== 'ERR_MODULE_NOT_FOUND') throw e;
    // The workspace symlink is not part of the function; load the traced file.
    const file = [
      path.join(process.cwd(), '../api/build', `${name}.js`),
      path.join(process.cwd(), 'packages/api/build', `${name}.js`),
    ].find(existsSync);
    if (!file) throw e;
    mod = await import(
      /* webpackIgnore: true */
      /* turbopackIgnore: true */
      pathToFileURL(file).href
    );
  }
  // CommonJS `exports.default = x` arrives as `mod.default.default`.
  return mod.default && mod.default.default !== undefined
    ? { ...mod.default, ...mod }
    : mod;
}
