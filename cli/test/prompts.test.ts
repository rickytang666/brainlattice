import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTerminal } from './helpers.js';

const plain = (text: string) => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');

let screen: string;

beforeEach(() => {
  useTerminal(true);
  process.stdin.setRawMode ??= () => process.stdin;
  screen = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
    screen += text;
    return true;
  });
});

const press = (sequence: string, name?: string, ctrl = false) =>
  process.stdin.emit('keypress', sequence, { sequence, name, ctrl, meta: false, shift: false });
const type = (text: string) => [...text].forEach((char) => press(char, /[a-z]/.test(char) ? char : undefined));

describe('enterKey', () => {
  const ask = async () =>
    (await import('../src/utils/prompts.js')).enterKey('API key', { hint: 'Get one', emptyAnswer: 'None' });

  it('shows how many characters were pasted, never the key', async () => {
    const answer = ask();
    await vi.waitFor(() => expect(screen).toContain('Get one'));
    type('sk-ant-secret');
    press('\r', 'return');
    expect(await answer).toBe('sk-ant-secret');
    expect(plain(screen)).toContain('[13 characters pasted]');
    expect(screen).not.toContain('secret');
  });

  it('says when nothing was entered', async () => {
    const answer = ask();
    await vi.waitFor(() => expect(screen).toContain('Get one'));
    press('\r', 'return');
    expect(await answer).toBe('');
    expect(plain(screen)).toContain('None');
  });
});

describe('confirm', () => {
  const ask = async () => (await import('../src/utils/prompts.js')).confirm('Delete it?');

  it.each([
    ['enter alone', [], false],
    ['y, which only enter may answer', ['y'], false],
    ['the up arrow', ['up'], true],
  ])('answers after %s', async (_name, keys, expected) => {
    const answer = ask();
    await vi.waitFor(() => expect(screen).toContain('Delete it?'));
    keys.forEach((key) => press(key, key));
    press('\r', 'return');
    expect(await answer).toBe(expected);
  });
});

describe('enterText', () => {
  it('keeps the current value on enter', async () => {
    const { enterText } = await import('../src/utils/prompts.js');
    const answer = enterText('Vault', { example: 'For example', current: '~/vault' });
    await vi.waitFor(() => expect(screen).toContain('~/vault'));
    press('\r', 'return');
    expect(await answer).toBe('~/vault');
  });
});

describe('readShellLine', () => {
  const read = async () => (await import('../src/utils/prompts.js')).readShellLine();

  it('ignores esc, which would otherwise close the shell', async () => {
    const line = read();
    await vi.waitFor(() => expect(screen).toContain('brainlattice'));
    press('\x1b', 'escape');
    type('list');
    press('\r', 'return');
    expect(await line).toBe('list');
  });

  it.each([
    ['ctrl+c', () => press('\x03', 'c', true)],
    ['ctrl+d', () => press('\x04', 'd', true)],
  ])('is cancelled by %s', async (_name, stop) => {
    const line = read();
    const { PromptCancelled } = await import('../src/utils/terminal.js');
    const outcome = expect(line).rejects.toBeInstanceOf(PromptCancelled);
    await vi.waitFor(() => expect(screen).toContain('brainlattice'));
    stop();
    await outcome;
  });

  it('only quits on ctrl+d when the line was already empty', async () => {
    const line = read();
    await vi.waitFor(() => expect(screen).toContain('brainlattice'));
    type('x');
    press('\x01', 'a', true);
    press('\x04', 'd', true);
    type('list');
    press('\r', 'return');
    expect(await line).toBe('list');
  });

  it('shows the cursor without color', async () => {
    vi.stubEnv('NO_COLOR', '1');
    const line = read();
    await vi.waitFor(() => expect(screen).toContain('brainlattice'));
    type('abc');
    press('\x02', 'b', true);
    expect(screen).toContain('ab█c');
    expect(screen).not.toMatch(/\u001b\[[\d;]*m/);
    press('\r', 'return');
    await line;
  });

  it('runs through piped lines, then ends', async () => {
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from(['list\ninfo\n']) as never);
    expect([await read(), await read()]).toEqual(['list', 'info']);
    await expect(read()).rejects.toThrow();
    expect(screen).toBe('');
  });
});
