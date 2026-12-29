import { Command } from 'commander';
import chalk from 'chalk';
import { getConfig, isSignedIn, type CliConfig } from '../utils/config.js';
import { createApiClient } from '../utils/client.js';
import { errorMessage } from '../utils/errors.js';
import { providerInfo, readLLMKey, type LLMKey } from '../utils/llmKey.js';
import type { Project } from '../utils/replies.js';
import { reportError, stoppable } from '../utils/terminal.js';
import { loading } from '../utils/spinner.js';
import { warn } from '../utils/ui.js';

const LABEL_WIDTH = 10;

export const statusCommand = new Command('status')
  .description('Check the status of your configuration and connection to the backend')
  .option('--json', 'Print the status as JSON, without the API key')
  .action(async (options) => {
    const config = getConfig();
    const llm = readLLMKey(config);
    if (!options.json) printLocalConfig(config, llm);

    let backend: BackendStatus;
    try {
      backend = await loading('Connecting to the backend', () => stoppable(checkBackend));
    } catch (error) {
      return reportError(error);
    }
    if (backend.error) process.exitCode = 1;

    if (options.json) {
      const status = {
        signed_in: isSignedIn(config),
        user_id: config.user_id,
        provider: llm?.provider ?? null,
        default_vault: config.default_vault || null,
        backend,
      };
      console.log(JSON.stringify(status, null, 2));
      return;
    }

    printRow('Backend', backend.error ? chalk.red(backend.error) : `connected in ${backend.latency_ms}ms`);
    if (!backend.error) printRow('Projects', String(backend.project_count));
    if (!llm || !config.default_vault) console.log();
    printMissing(config, llm);
  });

interface BackendStatus {
  connected: boolean;
  latency_ms?: number;
  project_count?: number;
  error?: string;
}

async function checkBackend(signal: AbortSignal): Promise<BackendStatus> {
  const start = Date.now();
  try {
    const projects = await createApiClient(signal).get<Project[]>('projects/list');
    return { connected: true, latency_ms: Date.now() - start, project_count: projects.length };
  } catch (error) {
    if (signal.aborted) throw error;
    return { connected: false, error: errorMessage(error) };
  }
}

const printRow = (label: string, value: string) => console.log(chalk.dim(label.padEnd(LABEL_WIDTH)) + value);

function printLocalConfig(config: CliConfig, llm: LLMKey | null): void {
  printRow('Account', isSignedIn(config) ? 'signed in' : 'signed out');
  printRow('User ID', config.user_id || 'none');
  printRow('API key', llm ? `set, for ${providerInfo(llm.provider).label}` : chalk.yellow('missing'));
  printRow('Vault', config.default_vault || chalk.yellow('no default'));
}

function printMissing(config: CliConfig, llm: LLMKey | null): void {
  if (!llm) warn('`gen` and `export` need an API key. Run `brainlattice config` to add one.');
  if (!config.default_vault)
    warn('There is no default vault. Run `brainlattice config`, or pass --vault to `gen` and `export`.');
}
