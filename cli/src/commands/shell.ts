import { Command, CommanderError } from 'commander';
import chalk from 'chalk';
import { showBanner } from '../utils/banner.js';
import { getConfig } from '../utils/config.js';
import { readLLMKey } from '../utils/llmKey.js';
import { isPromptCancelled } from '../utils/terminal.js';
import { input } from '@inquirer/prompts';

/** splits a line like a unix shell does, since terminals paste a dragged file's path in that form */
export function parseArgs(line: string, hasBackslashEscapes = process.platform !== 'win32'): string[] {
  const args: string[] = [];
  let current: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    const closingQuote = char === '"' || char === "'" ? line.indexOf(char, i + 1) : -1;
    // not \s: macos puts a narrow no-break space in screenshot names and pastes it unescaped
    if (char === ' ' || char === '\t') {
      if (current !== null) args.push(current);
      current = null;
    } else if (closingQuote !== -1) {
      current = (current ?? '') + line.slice(i + 1, closingQuote);
      i = closingQuote;
    } else if (char === '\\' && hasBackslashEscapes && i + 1 < line.length) {
      current = (current ?? '') + line[++i];
    } else {
      current = (current ?? '') + char;
    }
  }
  if (current !== null) args.push(current);
  return args;
}

function toCommand(line: string): string[] {
  const args = parseArgs(line);
  // our own messages tell people to run `brainlattice ...`, and some type it here
  if (args[0] === 'brainlattice') args.shift();
  const isDroppedPdf = args.length === 1 && /\.pdf$/i.test(args[0]);
  return isDroppedPdf ? ['gen', ...args] : args;
}

function setupHint(): string | null {
  const config = getConfig();
  const missing = [!readLLMKey(config) && 'an api key', !config.default_vault && 'a default vault'].filter(Boolean);
  return missing.length > 0 ? `you still need ${missing.join(' and ')}. type "config" to set up.` : null;
}

export async function runShell(program: Command, updateNotice: Promise<string | null>) {
  // apply exit override and custom output to all commands
  const applyConfig = (cmd: Command) => {
    cmd.exitOverride();
    cmd.configureOutput({
      writeErr: (str) => process.stdout.write(chalk.red(str)),
      writeOut: (str) => process.stdout.write(str),
    });
    cmd.commands.forEach(applyConfig);
  };
  applyConfig(program);

  console.clear();
  showBanner();
  console.log(chalk.gray('  type "exit" to quit, or "help" for commands\n'));
  const hint = setupHint();
  if (hint) console.log(chalk.yellow(`  ${hint}\n`));

  // held until the next prompt is about to be drawn, or it would land on top of one
  let pendingNotice: string | null = null;
  void updateNotice.then((notice) => (pendingNotice = notice));

  while (true) {
    if (pendingNotice) {
      console.log(pendingNotice);
      pendingNotice = null;
    }

    try {
      const line = await input({
        message: '',
        theme: {
          prefix: chalk.hex('#07b7d6').bold('brainlattice ❯'),
        }
      });

      const trimmed = line.trim();
      if (!trimmed) continue;

      if (trimmed === 'exit' || trimmed === 'quit') {
        process.stdout.write(chalk.gray('goodbye!\n'));
        process.exit(0);
      }

      if (trimmed === 'clear') {
        console.clear();
        showBanner();
        continue;
      }

      // reset state for next parse
      (program as any).args = [];
      (program as any).rawArgs = [];

      // commander expects node and script as prefix
      await program.parseAsync(['node', 'brainlattice', ...toCommand(trimmed)]);

    } catch (err: any) {
      // commands handle ctrl+c in their own prompts, so this one came from the shell's
      if (isPromptCancelled(err)) {
        process.stdout.write(chalk.gray('\ngoodbye!\n'));
        process.exit(0);
      }

      // commander already printed its own errors through configureOutput
      if (!(err instanceof CommanderError)) {
        process.stdout.write(chalk.red(`\n✖ error: ${err.message}\n`));
      }
    }
    console.log(); // spacer
  }
}
