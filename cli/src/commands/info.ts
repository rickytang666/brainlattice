import { Command } from 'commander';
import chalk from 'chalk';
import { accent } from '../utils/ui.js';

export const infoCommand = new Command('info')
  .description('show information about brainlattice and the project repo')
  .action(() => {
    console.log(`${chalk.bold('BrainLattice')} turns PDFs into linked Obsidian vaults.\n`);
    console.log(`${chalk.dim('Website')}  ${accent('https://brainlattice.rickytang.dev')}`);
    console.log(`${chalk.dim('Code')}     ${accent('https://github.com/rickytang666/brainlattice')}`);
  });
