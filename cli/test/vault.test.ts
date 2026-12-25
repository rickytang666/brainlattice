import path from 'node:path';
import { expect, it } from 'vitest';
import { baseName } from '../src/utils/vault.js';

it.each([
  ['Biology Notes.pdf', 'Biology Notes'],
  ['数学 Über.PDF', '数学 Über'],
  ['v1.2.pdf', 'v1.2'],
  ['Algorithms 4th ed..pdf', 'Algorithms 4th ed'],
  ['../../escaped.pdf', '.._.._escaped'],
  ['..\\escaped.pdf', '.._escaped'],
  ['/etc/passwd', '_etc_passwd'],
  ['..', 'untitled'],
  ['...pdf', 'untitled'],
  [' .. .pdf', 'untitled'],
  ['.pdf', 'untitled'],
])('puts %s in one folder inside the vault', (title, name) => {
  expect(baseName(title)).toBe(name);
  expect(path.dirname(path.join('/vault', name))).toBe(path.resolve('/vault'));
});
