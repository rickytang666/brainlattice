import fs from 'node:fs';
import path from 'node:path';
import { unzipSync } from 'fflate';

export function unzipInto(archive: Uint8Array, dir: string): void {
  const root = path.resolve(dir);
  const files = Object.entries(unzipSync(archive))
    .filter(([name]) => !name.endsWith('/'))
    .map(([name, contents]) => ({ name, contents, target: path.resolve(root, name) }));

  // every path is checked before the first write, so a bad archive leaves nothing behind
  const escaping = files.find(({ target }) => !target.startsWith(root + path.sep));
  if (escaping) throw new Error(`refusing to extract "${escaping.name}": it points outside the vault folder`);

  fs.mkdirSync(root, { recursive: true });
  for (const { target, contents } of files) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, contents);
  }
}
