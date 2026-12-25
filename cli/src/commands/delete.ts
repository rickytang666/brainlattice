import { Command } from 'commander';
import chalk from 'chalk';
import { confirm } from '@inquirer/prompts';
import { createApiClient } from '../utils/client.js';
import { findProjects, projectLabel, type Project } from '../utils/projects.js';
import { canPrompt, explainStop, isCancelled, isPromptCancelled, reportCancelled, reportError, stoppable } from '../utils/terminal.js';
import { createSpinner } from '../utils/spinner.js';

export const deleteCommand = new Command('delete')
  .description('delete a project')
  .argument('<identifier>', 'project ID or title')
  .option('-y, --yes', 'delete without asking first')
  .action(async (identifier, options) => {
    if (!options.yes && !canPrompt()) {
      console.error(chalk.red('✖ error: there is no terminal to confirm in. pass --yes to delete without asking.'));
      process.exitCode = 1;
      return;
    }

    const spinner = createSpinner({ text: 'searching for project...' }).start();
    try {
      const projects: Project[] = await stoppable((signal) => createApiClient(signal).get('projects/list'));
      const matches = findProjects(projects, identifier);

      if (matches.length === 0) {
        spinner.fail(chalk.red(`could not find project matching "${identifier}"`));
        process.exitCode = 1;
        return;
      }
      if (matches.length > 1) {
        spinner.fail(chalk.red(`${matches.length} projects match "${identifier}". run delete again with one of these ids:`));
        matches.forEach((p) => console.log(`  ${p.id}  ${chalk.gray(`created ${p.created_at}`)}`));
        process.exitCode = 1;
        return;
      }

      const [project] = matches;
      const name = projectLabel(project);
      spinner.stop();

      const shouldDelete =
        options.yes ||
        (await confirm({
          message: `are you sure you want to delete "${chalk.bold(name)}"? this cannot be undone.`,
          default: false,
        }));

      if (!shouldDelete) {
        console.log(chalk.gray('deletion cancelled.'));
        return;
      }

      spinner.start(`deleting "${name}"...`);
      await stoppable((signal) =>
        explainStop(signal, 'stopped, but the server may still delete it. `brainlattice list` shows whether it did.', () =>
          createApiClient(signal).delete(`project/${project.id}`),
        ),
      );
      spinner.succeed(chalk.green(`successfully deleted "${name}".`));
    } catch (err: any) {
      if (isPromptCancelled(err)) return reportCancelled('deletion cancelled.');
      spinner.stop();
      if (isCancelled(err)) return reportError(err);
      spinner.fail(`failed to delete project: ${err.message}`);
      process.exitCode = 1;
    }
  });
