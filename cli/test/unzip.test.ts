import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { unzipInto } from '../src/utils/unzip.js';

const vault = () => path.join(os.homedir(), 'vault');

describe('unzipInto', () => {
  it('writes nested and unicode files', () => {
    unzipInto(zipSync({ 'Schrödinger.md': strToU8('é'), dir: { 'a.md': strToU8('a') } }), vault());
    expect(fs.readFileSync(path.join(vault(), 'Schrödinger.md'), 'utf-8')).toBe('é');
    expect(fs.readFileSync(path.join(vault(), 'dir', 'a.md'), 'utf-8')).toBe('a');
  });

  it.each(['../escaped.md', '/escaped.md', 'a/../../escaped.md', '../vault-other/escaped.md'])(
    'refuses %s and writes nothing',
    (name) => {
      const archive = zipSync({ 'fine.md': strToU8('x'), [name]: strToU8('x') });
      expect(() => unzipInto(archive, vault())).toThrow('points outside the vault folder');
      expect(fs.existsSync(vault())).toBe(false);
    },
  );

  it('writes a symlink entry as a plain file', () => {
    const symlinkMode = (0o120777 << 16) >>> 0;
    unzipInto(zipSync({ link: [strToU8('/etc'), { os: 3, attrs: symlinkMode }] }), vault());
    expect(fs.lstatSync(path.join(vault(), 'link')).isFile()).toBe(true);
  });
});
