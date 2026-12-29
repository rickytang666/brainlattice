import { Command } from 'commander';
import chalk from 'chalk';
import { createApiClient } from '../utils/client.js';
import { getConfig, isSignedIn } from '../utils/config.js';
import { formatDate, missingParts, projectLabel, shortId } from '../utils/projects.js';
import type { Project } from '../utils/replies.js';
import { reportError, stoppable } from '../utils/terminal.js';
import { loading } from '../utils/spinner.js';
import { accent, warn } from '../utils/ui.js';

const MAX_TITLE_LENGTH = 30;
const STATUS_COLORS: Record<string, (text: string) => string> = {
  complete: chalk.green,
  processing: accent,
  uploading: accent,
  failed: chalk.red,
};

export const listCommand = new Command('list')
  .description('List all your projects')
  .option('--json', 'Print the projects as JSON')
  .action(async (options) => {
    try {
      const projects = await loading('Loading your projects', () =>
        stoppable((signal) => createApiClient(signal).get<Project[]>('projects/list')),
      );

      if (options.json) {
        const rows = projects.map(({ id, title, status, created_at, failed_parts, total_parts }) => ({
          id,
          title,
          status,
          created_at,
          failed_parts: failed_parts ?? null,
          total_parts: total_parts ?? null,
        }));
        console.log(JSON.stringify(rows, null, 2));
        return;
      }

      const signedIn = isSignedIn(getConfig());
      if (projects.length === 0) {
        console.log('No projects yet. Make one with `brainlattice gen`.');
        if (!signedIn) warn("You're signed out. Run `brainlattice login` to see your account's projects.");
        return;
      }

      printTable(projects);
      if (!signedIn) {
        console.log();
        warn(
          "You're signed out, so only this computer can see these. `brainlattice login` moves them to your account.",
        );
      }
    } catch (error) {
      reportError(error);
    }
  });

function shorten(title: string): string {
  return title.length > MAX_TITLE_LENGTH ? `${title.slice(0, MAX_TITLE_LENGTH - 3)}...` : title;
}

function printTable(projects: Project[]): void {
  const titles = projects.map((project) => shorten(projectLabel(project)));
  const widths = { id: 10, title: Math.max(...titles.map((title) => title.length), 'title'.length) + 2, status: 14 };
  console.log(
    chalk.dim(`${'ID'.padEnd(widths.id)}${'Title'.padEnd(widths.title)}${'Status'.padEnd(widths.status)}Created`),
  );
  projects.forEach(({ id, status, created_at, failed_parts, total_parts }, index) => {
    const colorStatus = STATUS_COLORS[status] ?? String;
    console.log(
      chalk.dim(shortId(id).padEnd(widths.id)) +
        titles[index].padEnd(widths.title) +
        colorStatus((status || 'unknown').padEnd(widths.status)) +
        formatDate(created_at),
    );
    const missing = missingParts(failed_parts, total_parts);
    if (missing) console.log(' '.repeat(widths.id) + chalk.yellow(`${missing}. Upload the PDF again to retry.`));
  });
}
