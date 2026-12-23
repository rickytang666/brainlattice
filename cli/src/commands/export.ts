import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import fs from 'node:fs';
import path from 'node:path';
import cliProgress from 'cli-progress';
import { createApiClient } from '../utils/client.js';
import { getConfig } from '../utils/config.js';
import { requireLLMKey } from '../utils/llmKey.js';
import { sleep } from '../utils/sleep.js';
import { exportVault } from '../utils/vault.js';
import os from 'node:os';
import { select } from '@inquirer/prompts';

const sanitizeName = (name: string) => name.replace(/[^a-z0-9]/gi, '_').toLowerCase();

const formatDate = (dateStr: string) => {
  try {
    const d = new Date(dateStr);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return 'unknown date';
  }
};

export const exportCommand = new Command('export')
  .description('export an existing project to an obsidian vault')
  .argument('[project_title]', 'optional project title to export directly')
  .option('-v, --vault <vault_path>', 'destination obsidian vault')
  .option('--mock', 'simulate the process without making api calls (for testing purposes)')
  .action(async (projectTitleArg, options) => {
    try {
      const config = getConfig();
      requireLLMKey(config);

      const vaultPathRaw = options.vault || config.default_vault;
      if (!vaultPathRaw) {
        throw new Error('no vault path specified. provide --vault or set a default via `brainlattice config`.');
      }
      const vaultPath = path.resolve(vaultPathRaw.replace('~', os.homedir()));

      const api = createApiClient();
      let projectTitle = projectTitleArg;
      let projectName = '';

      if (options.mock) {
        console.log(chalk.yellow('running in mock mode - no tokens will be used\n'));
        
        if (!projectTitle) {
          const selection = await select<{ id: string, name: string }>({
            message: 'Select a project to export:',
            loop: false,
            pageSize: 10,
            choices: [
              { name: `Quantum Computing Paper ${chalk.gray('(created Mar 2)')}`, value: { id: 'mock-1', name: 'quantum_paper' } },
              { name: `History of AI ${chalk.gray('(created Feb 28)')}`, value: { id: 'mock-2', name: 'ai_history' } },
              { name: `Biology Notes ${chalk.gray('(created Feb 15)')}`, value: { id: 'mock-3', name: 'biology_notes' } },
            ],
          });
          projectTitle = selection.id;
          projectName = selection.name;
        } else {
          projectName = `mock_${projectTitle}`;
        }

        const targetZipPath = path.join(vaultPath, `${projectName}.zip`);
        const extractDir = path.join(vaultPath, projectName);

        // simulate progress
        const exportBar = new cliProgress.SingleBar({
          format: `${chalk.magenta('vault exploration')} |${chalk.magenta('{bar}')}| {percentage}% | {step}`,
          barCompleteChar: '\u2588',
          barIncompleteChar: '\u2591',
          hideCursor: true
        });
        exportBar.start(100, 0, { step: 'preparing...' });
        for (let i = 0; i <= 100; i += 20) {
          await sleep(500);
          exportBar.update(i, { step: i < 50 ? 'generating notes...' : 'packing canvas...' });
        }
        exportBar.stop();

        const spinner = ora(`[mock] creating ${chalk.cyan(projectName + '.zip')}...`).start();
        await sleep(1000);
        if (!fs.existsSync(extractDir)) fs.mkdirSync(extractDir, { recursive: true });
        
        fs.writeFileSync(targetZipPath, 'mock zip content');
        fs.writeFileSync(path.join(extractDir, 'Exported Note.md'), `# Exported Note\nMock export for project ${projectTitle}`);
        spinner.succeed(`[mock] export complete! check ${chalk.cyan(extractDir)} for the notes.\n`);
        return;
      }

      // resolve project id/name
      const projectsSpinner = ora('fetching projects...').start();
      let projects: any[] = [];
      try {
        projects = await api.get('projects/list');
        projectsSpinner.stop();
      } catch (err: any) {
        projectsSpinner.fail('failed to fetch projects.');
        throw err;
      }

      if (projects.length === 0) {
        throw new Error('no projects found on remote server.');
      }

      if (projectTitleArg) {
        // title/name/filename match
        const searchStr = projectTitleArg.toLowerCase();
        const matches = projects.filter(p => 
          (p.title && p.title.toLowerCase() === searchStr) ||
          (p.name && p.name.toLowerCase() === searchStr) ||
          (p.filename && p.filename.toLowerCase() === searchStr)
        );

        if (matches.length === 1) {
          projectTitle = matches[0].id;
          projectName = sanitizeName(matches[0].title || matches[0].name || matches[0].filename || matches[0].id);
          console.log(chalk.gray(`matched project: ${matches[0].title || matches[0].name || matches[0].filename}`));
        } else if (matches.length > 1) {
          // multiple matches, use picker
          console.log(chalk.yellow(`multiple projects matched "${projectTitleArg}", please select one:`));
          projectTitle = null; 
        } else {
          // no matches, use picker
          console.log(chalk.yellow(`project "${projectTitleArg}" not found, please select from the list:`));
          projectTitle = null;
        }
      }

      if (!projectTitle) {
        const selection = await select<{ id: string, name: string }>({
          message: 'Select a project to export:',
          loop: false,
          pageSize: 10,
          choices: projects.map((p: any) => ({
            name: `${p.title || p.name || p.filename || p.id} ${chalk.gray(`(created ${formatDate(p.created_at)})`)}`,
            value: { 
              id: p.id, 
              name: sanitizeName(p.title || p.name || p.filename || p.id) 
            },
            description: `Status: ${p.status}`
          })),
        });
        
        projectTitle = selection.id;
        projectName = selection.name;
      }
      
      await exportVault(api, projectTitle, projectName, vaultPath);
    } catch (error: any) {
      console.error(chalk.red(`\n✖ error: ${error.message}`));
      process.exitCode = 1;
    }
  });
