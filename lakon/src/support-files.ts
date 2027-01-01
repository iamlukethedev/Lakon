// What a built server needs besides the generated modules: the runtime and the helpers, each from its one source.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { MARKER } from './emit.ts';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const copy = (path: string) => `${MARKER} as a copy. Do not edit.\n${readFileSync(path, 'utf8')}`;

/**
 * The picker of a `Photo` field, written beside the screens of an app that has one, and only there: it needs
 * packages that no other app is made to install. File names relative to the client's generated folder.
 */
export function photoFiles(): Map<string, string> {
  const from = at('../../app/src/lakon/photo/');
  return new Map(['_photo-field.tsx', '_photo.tsx', '_photo.web.tsx'].map((name) => [name, copy(from + name)]));
}

/** File names relative to the server folder. */
export function supportFiles(currency = 'GBP'): Map<string, string> {
  const files = new Map<string, string>();
  const runtime = at('../server/');
  for (const name of readdirSync(runtime)) if (name.endsWith('.ts')) files.set(`runtime/${name}`, copy(runtime + name));
  for (const name of readdirSync(runtime + 'site')) {
    if (name.endsWith('.ts')) files.set(`runtime/site/${name}`, copy(`${runtime}site/${name}`).replace("'../../../app/src/ui/icon-data.ts'", "'./icon-data.ts'"));
  }
  // What the app and a website share, so that they look alike.
  files.set('runtime/site/icon-data.ts', copy(at('../../app/src/ui/icon-data.ts')));
  files.set('palette.ts', copy(at('../../app/src/ui/palette.ts')));
  files.set('pure.ts', copy(at('../../app/src/lakon/pure.ts')));
  files.set('format.ts', copy(at('./server-format.ts')).replace("currency: 'GBP'", `currency: '${currency}'`));
  files.set('package.json', `${JSON.stringify({ '//': `${MARKER}. Do not edit.`, private: true, type: 'module' }, null, 2)}\n`);
  return files;
}
