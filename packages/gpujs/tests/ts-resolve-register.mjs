import { register } from 'node:module';

register(
  `data:text/javascript,${encodeURIComponent(`
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    if (specifier.endsWith('.js') && context.parentURL) {
      const tsSpec = specifier.slice(0, -3) + '.ts';
      const candidate = new URL(tsSpec, context.parentURL);
      if (candidate.protocol === 'file:' && fs.existsSync(fileURLToPath(candidate))) {
        return nextResolve(tsSpec, context);
      }
    }
    throw err;
  }
}
`)}`,
  import.meta.url,
);
