import { Command } from 'commander';
import { createApiClient, type ApiClient } from '../utils/client.js';
import { getConfig } from '../utils/config.js';
import { resolvePath } from '../utils/files.js';
import { requireLLMKey } from '../utils/llmKey.js';
import { choose } from '../utils/prompts.js';
import { findProjects, formatDate, projectLabel, shortId, type Project } from '../utils/projects.js';
import { canPrompt, reportError, stoppable } from '../utils/terminal.js';
import { loading } from '../utils/spinner.js';
import { answered, openRail, warn } from '../utils/ui.js';
import { exportVault } from '../utils/vault.js';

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
        throw new Error('no vault path specified. Pass --vault or set a default with `brainlattice config`.');
      }

      const vault = { vaultPath: resolvePath(vaultPathRaw), isDefaultVault: !options.vault };
      openRail('Export');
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
  const projects = await loading('Loading your projects', () => api.get('projects/list'));
  if (projects.length === 0) throw new Error('no projects found. Make one with `brainlattice gen`.');
  return projects;
}

async function chooseProject(projects: Project[], identifier?: string): Promise<Project> {
  const matches = identifier ? findProjects(projects, identifier) : [];
  if (matches.length === 1) {
    answered('Project', projectLabel(matches[0]));
    return matches[0];
  }

  const problem = describeProblem(matches, identifier);
  if (!canPrompt()) throw new Error(problem ?? 'say which project to export, by title or id. `brainlattice list` shows both.');
  if (problem) warn(problem);

  return choose(
    'Project',
    (matches.length > 0 ? matches : projects).map((project) => ({
      label: projectLabel(project),
      hint: [shortId(project.id), formatDate(project.created_at), project.status !== 'complete' && project.status].filter(Boolean).join(', '),
      value: project,
    })),
  );
}

function describeProblem(matches: Project[], identifier?: string): string | null {
  if (!identifier) return null;
  if (matches.length === 0) return `project "${identifier}" not found.`;
  return `${matches.length} projects match "${identifier}": ${matches.map(({ id }) => id).join(', ')}`;
}
