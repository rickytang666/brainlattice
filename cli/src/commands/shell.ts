import { type Command, CommanderError } from 'commander';
import chalk from 'chalk';
import { getConfig, type CliConfig } from '../utils/config.js';
import { errorMessage } from '../utils/errors.js';
import { readLLMKey } from '../utils/llmKey.js';
import { readShellLine } from '../utils/prompts.js';
import { isPromptCancelled, reportError } from '../utils/terminal.js';
import { warn } from '../utils/ui.js';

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
  let config: CliConfig;
  try {
    config = getConfig();
  } catch (error) {
    return errorMessage(error);
  }
  const missing = [!readLLMKey(config) && 'an API key', !config.default_vault && 'a default vault'].filter(Boolean);
  return missing.length > 0 ? `You still need ${missing.join(' and ')}. Type "config" to set up.` : null;
}

export async function runShell(program: Command, updateNotice: Promise<string | null>) {
  // by default commander exits on an error or --help, which would close the shell
  const applyConfig = (cmd: Command) => {
    cmd.exitOverride();
    cmd.configureOutput({
      writeErr: (str) => process.stdout.write(chalk.red(str)),
      writeOut: (str) => process.stdout.write(str),
    });
    cmd.commands.forEach(applyConfig);
  };
  applyConfig(program);

  console.log(
    `${chalk.bold('BrainLattice')} ${chalk.dim(`${program.version()}  type "help" for commands, "exit" to quit`)}`,
  );
  const hint = setupHint();
  if (hint) warn(hint);
  console.log();

  // held until the next prompt is about to be drawn, or it would land on top of one
  let pendingNotice: string | null = null;
  void updateNotice.then((notice) => (pendingNotice = notice));

  while (true) {
    if (pendingNotice) {
      console.log(pendingNotice);
      pendingNotice = null;
    }

    try {
      const trimmed = (await readShellLine()).trim();
      if (!trimmed) continue;

      if (trimmed === 'exit' || trimmed === 'quit') {
        process.exit(0);
      }

      if (trimmed === 'clear') {
        console.clear();
        continue;
      }

      // reset state for next parse
      program.args = [];
      // commander leaves this one out of its types
      (program as Command & { rawArgs: string[] }).rawArgs = [];

      // commander expects node and script as prefix
      await program.parseAsync(['node', 'brainlattice', ...toCommand(trimmed)]);
    } catch (err) {
      // commands handle ctrl+c in their own prompts, so this one came from the shell's
      if (isPromptCancelled(err)) {
        process.exit(0);
      }

      // commander already printed its own errors through configureOutput
      if (!(err instanceof CommanderError)) reportError(err);
    }
    console.log();
  }
}
