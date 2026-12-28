import { Command } from 'commander';
import { createApiClient } from '../utils/client.js';
import { confirm } from '../utils/prompts.js';
import { findProjects, formatDate, projectLabel } from '../utils/projects.js';
import type { Project } from '../utils/replies.js';
import {
  canPrompt,
  explainStop,
  reportCancelled,
  isPromptCancelled,
  reportError,
  stoppable,
} from '../utils/terminal.js';
import { loading } from '../utils/spinner.js';
import { done } from '../utils/ui.js';

export const deleteCommand = new Command('delete')
  .description('Delete a project')
  .argument('<identifier>', 'Project ID or title')
  .option('-y, --yes', 'Delete without asking first')
  .action(async (identifier, options) => {
    try {
      if (!options.yes && !canPrompt())
        throw new Error('there is no terminal to confirm in. Pass --yes to delete without asking.');

      const project = await findProject(identifier);
      const name = projectLabel(project);
      if (!options.yes && !(await confirm(`Delete "${name}"? This can't be undone.`))) {
        done('Nothing was deleted');
        return;
      }

      await loading(`Deleting "${name}"`, () =>
        stoppable((signal) =>
          explainStop(
            signal,
            'Stopped, but the server may still delete it. `brainlattice list` shows whether it did.',
            () => createApiClient(signal).delete(`project/${project.id}`),
          ),
        ),
      );
      done(`Deleted "${name}"`);
    } catch (error) {
      if (isPromptCancelled(error)) return reportCancelled('Cancelled, nothing was deleted.');
      reportError(error);
    }
  });

async function findProject(identifier: string): Promise<Project> {
  const projects = await loading('Loading your projects', () =>
    stoppable((signal) => createApiClient(signal).get<Project[]>('projects/list')),
  );
  const matches = findProjects(projects, identifier);
  if (matches.length === 0) throw new Error(`project "${identifier}" not found.`);
  if (matches.length > 1) {
    const ids = matches.map(({ id, created_at }) => `${id}  created ${formatDate(created_at)}`);
    throw new Error(
      [`${matches.length} projects match "${identifier}". Run delete again with one of these IDs:`, ...ids].join('\n'),
    );
  }
  return matches[0];
}
