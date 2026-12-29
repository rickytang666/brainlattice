import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const file = process.argv[2] ?? fileURLToPath(new URL('../dist/index.js', import.meta.url));

const host = String.raw`(?:localhost|[\w.-]+\.local(?:host)?|127(?:\.\d+)+|0\.0\.0\.0|\[::1\])`;
const localAddress = new RegExp(`["'\`](https?://${host}(?![\\w.-])[^"'\`]*|${host}:\\d[^"'\`]*)`, 'gi');
// the login step listens on this computer on purpose, on a port picked at runtime
const loginCallback = 'http://127.0.0.1:${';

const found = [...fs.readFileSync(file, 'utf8').matchAll(localAddress)]
  .map(([, address]) => address)
  .filter((address) => !address.startsWith(loginCallback));

if (found.length > 0) {
  console.error(`This build points at a local address: ${[...new Set(found)].join(', ')}`);
  console.error(
    'Remove cli/.env, unset BRAINLATTICE_DEFAULT_API_URL and BRAINLATTICE_FRONTEND_URL in your shell, then publish again.',
  );
  process.exit(1);
}
