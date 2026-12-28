import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const cli = fileURLToPath(new URL('..', import.meta.url));
const LIVE_API = 'https://api.example.com/api';
const LIVE_WEBSITE = 'https://example.com';

function run(args: string[], env: Record<string, string> = {}) {
  const { status, stdout, stderr } = spawnSync(process.execPath, args, {
    cwd: cli,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
  return { status, output: stdout + stderr };
}

function checkBuild(api: string, website: string) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'brainlattice-build-'));
  try {
    const build = run(['node_modules/tsup/dist/cli-default.js', '--out-dir', out], {
      BRAINLATTICE_DEFAULT_API_URL: api,
      BRAINLATTICE_FRONTEND_URL: website,
    });
    expect(build.status, build.output).toBe(0);
    return run(['scripts/check-release.js', path.join(out, 'index.js')]);
  } finally {
    fs.rmSync(out, { recursive: true });
  }
}

it('lets a build with public addresses through', { timeout: 30_000 }, () => {
  expect(checkBuild(LIVE_API, LIVE_WEBSITE)).toEqual({ status: 0, output: '' });
});

it.each([
  ['http://127.0.0.1:8000/api', LIVE_WEBSITE, 'http://127.0.0.1:8000/api'],
  ['http://0.0.0.0:8000/api', LIVE_WEBSITE, 'http://0.0.0.0:8000/api'],
  ['http://[::1]:8000/api', LIVE_WEBSITE, 'http://[::1]:8000/api'],
  [LIVE_API, 'http://localhost', 'http://localhost'],
  [LIVE_API, 'localhost:5173', 'localhost:5173'],
  [LIVE_API, 'https://my-mac.local:5173', 'https://my-mac.local:5173'],
])('stops a build with the server %s and website %s', { timeout: 30_000 }, (api, website, address) => {
  const { status, output } = checkBuild(api, website);
  expect(status).toBe(1);
  expect(output).toContain(`local address: ${address}\n`);
  expect(output).toContain('Remove cli/.env');
});
