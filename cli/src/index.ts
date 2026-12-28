#!/usr/bin/env node
import { Command } from 'commander';

import { configCommand } from './commands/config.js';
import { authCommand, whoamiCommand, logoutCommand } from './commands/auth.js';
import { genCommand } from './commands/gen.js';
import { statusCommand } from './commands/status.js';

import { exportCommand } from './commands/export.js';
import { listCommand } from './commands/list.js';
import { deleteCommand } from './commands/delete.js';
import { infoCommand } from './commands/info.js';
import { findUpdateNotice } from './utils/notifier.js';
import { runShell } from './commands/shell.js';
import { reportError } from './utils/terminal.js';

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');
const VERSION = pkg.version;

const program = new Command();

const updateNotice = findUpdateNotice(VERSION);

program
  .name('brainlattice')
  .description('CLI to extract PDFs into Obsidian vaults')
  .version(VERSION, '-V, --version', 'Output the version number')
  .helpOption('-h, --help', 'Display help for command')
  .helpCommand('help [command]', 'Display help for command');

program.addCommand(configCommand);
program.addCommand(authCommand);
program.addCommand(whoamiCommand);
program.addCommand(logoutCommand);
program.addCommand(listCommand);
program.addCommand(genCommand);
program.addCommand(statusCommand);
program.addCommand(exportCommand);
program.addCommand(deleteCommand);
program.addCommand(infoCommand);
// addCommand doesn't pass the help option down
program.commands.forEach((command) => command.copyInheritedSettings(program));

// enter interactive shell if no args
if (process.argv.length <= 2) {
  // not awaited: node prints a warning when piped input ends while a top-level await is pending
  void runShell(program, updateNotice);
} else {
  try {
    await program.parseAsync();
  } catch (error) {
    reportError(error);
  }
  const notice = await updateNotice;
  // stderr, so it never ends up inside --json output
  if (notice) console.error(notice);
}
