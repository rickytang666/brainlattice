import { Command } from 'commander';
import chalk from 'chalk';
import { createApiClient } from '../utils/client.js';
import { getConfig, isSignedIn } from '../utils/config.js';
import { formatDate, projectLabel, shortId, type Project } from '../utils/projects.js';
import { isCancelled, reportError, stoppable } from '../utils/terminal.js';
import { createSpinner } from '../utils/spinner.js';

const MAX_TITLE_LENGTH = 30;
const STATUS_COLORS: Record<string, (text: string) => string> = {
  complete: chalk.green,
  processing: chalk.yellow,
  uploading: chalk.yellow,
  failed: chalk.red,
};

export const listCommand = new Command('list')
  .description('list all your projects')
  .option('--json', 'print the projects as json')
  .action(async (options) => {
    const spinner = createSpinner({ text: 'fetching projects...', isSilent: options.json }).start();
    try {
      const projects: Project[] = await stoppable((signal) => createApiClient(signal).get('projects/list'));
      spinner.stop();

      if (options.json) {
        const rows = projects.map(({ id, title, status, created_at }) => ({ id, title, status, created_at }));
        console.log(JSON.stringify(rows, null, 2));
        return;
      }

      const signedIn = isSignedIn(getConfig());
      if (projects.length === 0) {
        console.log(chalk.yellow(`\n${signedIn ? '' : "you're signed out. run `brainlattice login` to see your account's projects.\n"}no projects found. use \`brainlattice gen\` to create one!\n`));
        return;
      }

      printTable(projects);
      if (!signedIn) {
        console.log(chalk.yellow("you're signed out, so only this computer can see these. `brainlattice login` moves them to your account.\n"));
      }
    } catch (err: any) {
      spinner.stop();
      if (isCancelled(err)) return reportError(err);
      console.error(chalk.red(`\n✖ error: failed to fetch projects. ${err.message}\n`));
      process.exitCode = 1;
    }
  });

function shorten(title: string): string {
  return title.length > MAX_TITLE_LENGTH ? `${title.slice(0, MAX_TITLE_LENGTH - 3)}...` : title;
}

function printTable(projects: Project[]): void {
  const titles = projects.map((project) => shorten(projectLabel(project)));
  const widths = { id: 10, title: Math.max(...titles.map((title) => title.length), 'title'.length) + 2, status: 14, created: 20 };
  const totalWidth = Object.values(widths).reduce((sum, width) => sum + width, 0);

  console.log(chalk.bold.blue('\nyour brainlattice projects\n'));
  console.log(chalk.bold('id'.padEnd(widths.id) + 'title'.padEnd(widths.title) + 'status'.padEnd(widths.status) + 'created'));
  console.log(chalk.gray('─'.repeat(totalWidth)));

  projects.forEach(({ id, status, created_at }, index) => {
    const colorStatus = STATUS_COLORS[status] ?? chalk.white;
    console.log(
      chalk.gray(shortId(id).padEnd(widths.id)) +
        titles[index].padEnd(widths.title) +
        colorStatus((status || 'unknown').padEnd(widths.status)) +
        formatDate(created_at),
    );
  });
  console.log(chalk.gray(`\n(${projects.length} project${projects.length === 1 ? '' : 's'} total)\n`));
}
