import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import { confirm } from '@inquirer/prompts';
import { createApiClient } from '../utils/client.js';
import { getConfig } from '../utils/config.js';

export const deleteCommand = new Command('delete')
  .description('delete a project')
  .argument('<identifier>', 'project ID or title')
  .action(async (identifier) => {
    const config = getConfig();
    if (!config.user_id) {
       console.log(chalk.yellow('\n⚠ not logged in. run `brainlattice login` to get started.\n'));
       return;
    }

    const spinner = ora('searching for project...').start();
    try {
      const api = createApiClient();
      const res = await api.get('projects/list');
      const projects: any[] = res.data || [];

      const wantedTitle = identifier.toLowerCase();
      const matchById = projects.find((p) => p.id === identifier);
      const matches = matchById ? [matchById] : projects.filter((p) => p.title?.toLowerCase() === wantedTitle);

      if (matches.length === 0) {
        spinner.fail(chalk.red(`could not find project matching "${identifier}"`));
        process.exitCode = 1;
        return;
      }
      if (matches.length > 1) {
        spinner.fail(chalk.red(`${matches.length} projects are named "${identifier}". run delete again with one of these ids:`));
        matches.forEach((p) => console.log(`  ${p.id}  ${chalk.gray(`created ${p.created_at}`)}`));
        process.exitCode = 1;
        return;
      }

      const [project] = matches;
      const name = project.title || project.id;
      spinner.stop();

      const shouldDelete = await confirm({
        message: `are you sure you want to delete "${chalk.bold(name)}"? this cannot be undone.`,
        default: false,
      });

      if (!shouldDelete) {
        console.log(chalk.gray('deletion cancelled.'));
        return;
      }

      spinner.start(`deleting "${name}"...`);
      await api.delete(`project/${project.id}`);
      spinner.succeed(chalk.green(`successfully deleted "${name}".`));

    } catch (err: any) {
      if (err.name === 'ExitPromptError') {
        console.log(chalk.gray('deletion cancelled.'));
        return;
      }
      if (spinner.isSpinning) {
        spinner.fail('failed to delete project.');
      }
      // error is already logged by api client interceptor
      process.exitCode = 1;
    }
  });
