import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { resolvePath } from '../src/utils/files.js';

it.each([
  ['~/vault', () => path.join(os.homedir(), 'vault')],
  ['~', () => os.homedir()],
  ['/Library/iCloud~md~obsidian/vault', () => '/Library/iCloud~md~obsidian/vault'],
])('resolves %s', (input, expected) => {
  expect(resolvePath(input)).toBe(expected());
});
