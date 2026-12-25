import { Command } from 'commander';
import chalk from 'chalk';
import { select } from '@inquirer/prompts';
import { createApiClient, type ApiClient } from '../utils/client.js';
import { getConfig } from '../utils/config.js';
import { resolvePath } from '../utils/files.js';
import { requireLLMKey } from '../utils/llmKey.js';
import { findProjects, formatDate, projectLabel, shortId, type Project } from '../utils/projects.js';
import { canPrompt, reportError, stoppable } from '../utils/terminal.js';
import { exportVault } from '../utils/vault.js';
import { createSpinner } from '../utils/spinner.js';

const sanitizeName = (name: string) => name.replace(/[^a-z0-9]/gi, '_').toLowerCase();

export const exportCommand = new Command('export')
  .description('export an existing project to an obsidian vault')
  .argument('[project]', 'project ID or title, or leave it out to pick from a list')
  .option('-v, --vault <vault_path>', 'destination obsidian vault')
  .action(async (identifier: string | undefined, options) => {
    try {
      const config = getConfig();
      requireLLMKey(config);

      const vaultPathRaw = options.vault || config.default_vault;
      if (!vaultPathRaw) {
        throw new Error('no vault path specified. provide --vault or set a default via `brainlattice config`.');
      }

      const vault = { vaultPath: resolvePath(vaultPathRaw), isDefaultVault: !options.vault };
      await stoppable(async (signal) => {
        const api = createApiClient(signal);
        const project = await chooseProject(await fetchProjects(api), identifier);
        await exportVault(api, project.id, sanitizeName(projectLabel(project)), vault, signal);
      });
    } catch (error) {
      reportError(error);
    }
  });

async function fetchProjects(api: ApiClient): Promise<Project[]> {
  const spinner = createSpinner({ text: 'fetching projects...' }).start();
  try {
    const projects = await api.get('projects/list');
    if (projects.length === 0) throw new Error('no projects found on remote server.');
    return projects;
  } finally {
    spinner.stop();
  }
}

async function chooseProject(projects: Project[], identifier?: string): Promise<Project> {
  const matches = identifier ? findProjects(projects, identifier) : [];
  if (matches.length === 1) {
    console.log(chalk.gray(`matched project: ${projectLabel(matches[0])}`));
    return matches[0];
  }

  const problem = describeProblem(matches, identifier);
  if (!canPrompt()) throw new Error(problem ?? 'say which project to export, by title or id. `brainlattice list` shows both.');
  if (problem) console.log(chalk.yellow(problem));

  return select<Project>({
    message: 'Select a project to export:',
    loop: false,
    pageSize: 10,
    choices: (matches.length > 0 ? matches : projects).map((project) => ({
      name: `${projectLabel(project)} ${chalk.gray(`(${shortId(project.id)}, created ${formatDate(project.created_at)})`)}`,
      value: project,
      description: `Status: ${project.status}`,
    })),
  });
}

function describeProblem(matches: Project[], identifier?: string): string | null {
  if (!identifier) return null;
  if (matches.length === 0) return `project "${identifier}" not found.`;
  return `${matches.length} projects match "${identifier}": ${matches.map(({ id }) => id).join(', ')}`;
}
