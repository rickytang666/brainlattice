import { input } from '@inquirer/prompts';
import { Command } from 'commander';
import { describe, expect, it, vi } from 'vitest';
import { captureOutput, run, startApi, writeConfig } from './helpers.js';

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
  it('stays open after a command fails or is unknown, and exits on ctrl+c', async () => {
    writeConfig({});
    await startApi({ 'GET /api/projects/list': { status: 503, body: { detail: 'down' } } });
    const lines = ['list', 'nonsense', 'info'];
    vi.mocked(input).mockImplementation((async () => {
      const next = lines.shift();
      if (next) return next;
      throw Object.assign(new Error('closed'), { name: 'ExitPromptError' });
    }) as never);
    vi.spyOn(console, 'clear').mockImplementation(() => {});
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${code}`);
    });
    const output = captureOutput();

    const { runShell } = await import('../src/commands/shell.js');
    const { listCommand } = await import('../src/commands/list.js');
    const { infoCommand } = await import('../src/commands/info.js');
    const program = new Command().addCommand(listCommand).addCommand(infoCommand);

    await expect(runShell(program)).rejects.toThrow('exit 0');
    expect(output()).toContain('down (http 503)');
    expect(output()).toContain(REPO);
  });
});
