import { Command } from 'commander';
import { expect, it, onTestFinished, vi } from 'vitest';
import { captureOutput, damageConfig } from './helpers.js';

vi.mock('../src/utils/notifier.js', () => ({ findUpdateNotice: async () => null }));

it('prints an error a command did not catch, without a stack trace', async () => {
  damageConfig();
  const { argv } = process;
  process.argv = ['node', 'brainlattice', 'whoami'];
  onTestFinished(() => {
    process.argv = argv;
  });
  const output = captureOutput();
  await import('../src/index.js');
  expect(output()).toContain('are damaged');
  expect(output()).not.toContain('at getConfig');
  expect(process.exitCode).toBe(1);
});

it('uses sentence case and correct names in all help text', async () => {
  const parse = vi.spyOn(Command.prototype, 'parseAsync').mockResolvedValue(new Command());
  const { argv } = process;
  process.argv = ['node', 'brainlattice', '--help'];
  onTestFinished(() => {
    process.argv = argv;
  });
  await import('../src/index.js');
  const program = parse.mock.contexts[0] as Command;
  const texts = [program, ...program.commands].flatMap((command) => {
    const help = command.createHelp();
    const listed = [
      ...help.visibleCommands(command),
      ...help.visibleOptions(command),
      ...help.visibleArguments(command),
    ];
    return [
      command.description(),
      ...listed.map((item) => (item instanceof Command ? item.description() : item.description)),
    ];
  });
  expect(texts).toContain('List all your projects');
  expect(
    texts.filter((text) => !/^[A-Z]/.test(text) || /\b(brainlattice|obsidian|pdf|json|api|ai)\b/.test(text)),
  ).toEqual([]);
});
