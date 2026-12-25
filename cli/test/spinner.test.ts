import ora from 'ora';
import { beforeEach, expect, it, vi } from 'vitest';
import { captureOutput, useTerminal } from './helpers.js';

vi.mock('ora');

beforeEach(() => {
  vi.stubEnv('CI', '');
  vi.stubEnv('TERM', 'xterm-256color');
  vi.mocked(ora).mockReturnValue({ start: vi.fn().mockReturnThis(), stop: vi.fn() } as never);
});

const liveLine = () => {
  const { isSilent, suffixText } = vi.mocked(ora).mock.lastCall![0] as { isSilent: boolean; suffixText: () => string };
  return { isSilent, text: suffixText() };
};

it('leaves ctrl+c to the terminal', async () => {
  const { loading } = await import('../src/utils/spinner.js');
  await loading('Loading', async () => {});
  expect(ora).toHaveBeenLastCalledWith(expect.objectContaining({ discardStdin: false }));
});

it.each([true, false])('shows a live line only in a terminal (%s)', async (isTerminal) => {
  useTerminal(isTerminal);
  const output = captureOutput();
  const { step } = await import('../src/utils/spinner.js');
  await step('Writing notes', 'Wrote the notes', async (relabel) => {
    relabel('Writing notes 38/142');
    expect(liveLine().isSilent).toBe(!isTerminal);
    expect(liveLine().text).toContain('Writing notes 38/142');
  });
  expect(output()).toBe('◇  Wrote the notes [0s]');
});

it('keeps the name of a step that failed', async () => {
  const output = captureOutput();
  const { step } = await import('../src/utils/spinner.js');
  await expect(step('Writing notes', 'Wrote the notes', () => Promise.reject(new Error('no')))).rejects.toThrow('no');
  expect(output()).toBe('■  Writing notes [0s]');
});
