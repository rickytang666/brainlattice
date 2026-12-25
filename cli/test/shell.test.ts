import { input, select } from '@inquirer/prompts';
import { Command } from 'commander';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelled, captureOutput, KEY, readConfig, run, startApi, useTerminal, writeConfig } from './helpers.js';

vi.mock('@inquirer/prompts');

const REPO = 'https://github.com/rickytang666/brainlattice';

describe('info', () => {
  it('links the repo', async () => {
    const output = captureOutput();
    const { infoCommand } = await import('../src/commands/info.js');
    await run(infoCommand);
    expect(output()).toContain(REPO);
  });
});

describe('shell', () => {
  beforeEach(() => {
    useTerminal(true);
    vi.spyOn(console, 'clear').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
  });

  // types each line, then presses ctrl+c
  async function type(lines: string[], notice: Promise<string | null> = Promise.resolve(null), onPrompt = () => {}) {
    const stdout: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => !!stdout.push(String(text)));
    const output = captureOutput();
    const drawnBeforePrompt: string[] = [];
    vi.mocked(input).mockImplementation((async () => {
      drawnBeforePrompt.push(output());
      onPrompt();
      const next = lines.shift();
      if (next) return next;
      throw cancelled();
    }) as never);

    const gen = vi.fn();
    const { runShell } = await import('../src/commands/shell.js');
    const { listCommand } = await import('../src/commands/list.js');
    const { infoCommand } = await import('../src/commands/info.js');
    const { configCommand } = await import('../src/commands/config.js');
    const program = new Command();
    program.command('gen').argument('<pdf>').action((pdf) => gen(pdf));
    [listCommand, infoCommand, configCommand].forEach((command) => program.addCommand(command));

    await expect(runShell(program, notice)).rejects.toThrow('exit 0');
    return { output: output(), stdout: stdout.join(''), drawnBeforePrompt, gen };
  }

  it('stays open after a command fails or is unknown, and exits on ctrl+c', async () => {
    writeConfig({});
    await startApi({ 'GET /api/projects/list': { status: 503, body: { detail: 'down' } } });
    const { output } = await type(['list', 'nonsense', 'info']);
    expect(output).toContain('down (http 503)');
    expect(output).toContain(REPO);
  });

  it('stays open when a command is cancelled in its own prompt', async () => {
    writeConfig(KEY);
    vi.mocked(select).mockRejectedValueOnce(cancelled());
    const { output } = await type(['config', 'info']);
    expect(output).toContain('nothing was saved');
    expect(output).toContain(REPO);
    expect(readConfig()).toMatchObject(KEY);
  });

  it.each([
    ['a dragged path with a space', 'gen /tmp/My\\ Notes\\ \\(1\\).pdf ', '/tmp/My Notes (1).pdf'],
    ['a dropped pdf without a command', '/tmp/My\\ Notes.PDF ', '/tmp/My Notes.PDF'],
    ['a command copied from a message', 'brainlattice gen a.pdf', 'a.pdf'],
  ])('runs gen for %s', async (_name, line, pdf) => {
    expect((await type([line])).gen).toHaveBeenCalledExactlyOnceWith(pdf);
  });

  it('prints a usage error once', async () => {
    const { stdout } = await type(['gen a.pdf b.pdf']);
    expect(stdout.match(/too many arguments/g)).toHaveLength(1);
  });

  it.each([
    [{}, 'you still need an api key and a default vault'],
    [KEY, 'you still need a default vault'],
    [{ ...KEY, default_vault: '~/vault' }, null],
  ])('says what is left to set up with %o', async (config, hint) => {
    writeConfig(config);
    const { output } = await type([]);
    if (hint) expect(output).toContain(hint);
    else expect(output).not.toContain('you still need');
  });

  it('holds a late update notice until the next prompt', async () => {
    let arrive: (notice: string) => void;
    const notice = new Promise<string>((resolve) => (arrive = resolve));
    const { drawnBeforePrompt } = await type(['info', 'info'], notice, () => arrive('update available'));
    expect(drawnBeforePrompt[0]).not.toContain('update available');
    expect(drawnBeforePrompt[1]).toContain('update available');
    expect(drawnBeforePrompt[2].match(/update available/g)).toHaveLength(1);
  });
});

describe('parseArgs', () => {
  it.each([
    ['quotes', `export "Linear Algebra" 'b c'`, ['export', 'Linear Algebra', 'b c']],
    ['a quote inside a word', `gen '/tmp/it'\\''s.pdf'`, ['gen', "/tmp/it's.pdf"]],
    ['an apostrophe that never closes', "delete Ricky's", ['delete', "Ricky's"]],
    ['the narrow space in a screenshot name', 'gen a\u202fPM.pdf', ['gen', 'a\u202fPM.pdf']],
    ['a trailing backslash', 'gen a\\', ['gen', 'a\\']],
  ])('handles %s', async (_name, line, expected) => {
    const { parseArgs } = await import('../src/commands/shell.js');
    expect(parseArgs(line, true)).toEqual(expected);
  });

  it('leaves windows paths alone', async () => {
    const { parseArgs } = await import('../src/commands/shell.js');
    expect(parseArgs('gen C:\\docs\\a.pdf', false)).toEqual(['gen', 'C:\\docs\\a.pdf']);
  });
});
