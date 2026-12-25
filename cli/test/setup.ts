import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, vi } from 'vitest';

vi.mock('../src/utils/sleep.js', () => ({ sleep: () => Promise.resolve() }));

beforeEach(() => {
  // left for the os to clean up: a recursive delete here could hit the real home folder if the stub failed
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'brainlattice-test-'));
  vi.stubEnv('HOME', home);
  vi.stubEnv('USERPROFILE', home);
  if (os.homedir() !== home) throw new Error('tests would touch the real home folder');
  vi.stubEnv('BRAINLATTICE_FRONTEND_URL', 'https://web.test');
  // nothing listens here: unset, the cli falls back to the live backend, which can take 10+ seconds to wake up
  vi.stubEnv('BRAINLATTICE_API_URL', 'http://127.0.0.1:1/api');
  // no animation: the streams tests pass off as a terminal can't move a cursor
  vi.stubEnv('CI', 'true');
  // the config path and backend url are read when the modules load
  vi.resetModules();
  process.exitCode = undefined;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});
