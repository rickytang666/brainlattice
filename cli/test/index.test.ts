import { expect, it, onTestFinished, vi } from 'vitest';
import { captureOutput, damageConfig } from './helpers.js';

vi.mock('../src/utils/notifier.js', () => ({ findUpdateNotice: async () => null }));

it('prints an error a command did not catch, without a stack trace', async () => {
  damageConfig();
  const { argv } = process;
  process.argv = ['node', 'brainlattice', 'whoami'];
  onTestFinished(() => void (process.argv = argv));
  const output = captureOutput();
  await import('../src/index.js');
  expect(output()).toContain('are damaged');
  expect(output()).not.toContain('at getConfig');
  expect(process.exitCode).toBe(1);
});
