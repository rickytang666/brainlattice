import chalk from 'chalk';
import cliProgress from 'cli-progress';
import path from 'node:path';
import type { ApiClient } from './client.js';
import { shortId } from './projects.js';
import { sleep } from './sleep.js';
import { explainStop } from './terminal.js';
import { downloadFile } from './transfer.js';
import { unzipInto } from './unzip.js';
import { createSpinner } from './spinner.js';

const POLL_INTERVAL_MS = 2000;

export interface VaultTarget {
  vaultPath: string;
  // false when it came from --vault, which the command to pick up again must then repeat
  isDefaultVault: boolean;
}

/** the command that gets a project's vault after ctrl+c stopped this one */
export function resumeCommand(projectId: string, { vaultPath, isDefaultVault }: VaultTarget): string {
  return `\`brainlattice export ${shortId(projectId)}${isDefaultVault ? '' : ` --vault "${vaultPath}"`}\``;
}

/** exports a project on the backend, then downloads the vault and unpacks it into a projectName folder in the vault */
export async function exportVault(
  api: ApiClient,
  projectId: string,
  projectName: string,
  vault: VaultTarget,
  signal: AbortSignal,
): Promise<void> {
  const resume = resumeCommand(projectId, vault);
  const spinner = createSpinner({ text: 'triggering obsidian vault export...' }).start();
  try {
    const trigger = await explainStop(
      signal,
      `stopped, but the server may already be writing the notes. run ${resume} to get the vault.`,
      () => api.postWithLLMKey(`project/${projectId}/export/obsidian`),
    );
    spinner.succeed(trigger.already_running ? 'an export is already running, waiting for it.' : 'obsidian export triggered.');

    await explainStop(
      signal,
      `stopped waiting, but the server is still writing the notes. run ${resume} to get the vault.`,
      () => waitForExport(api, projectId, signal),
    );

    spinner.start('downloading vault...');
    await explainStop(signal, `stopped before the vault was saved. run ${resume} to get it.`, async () => {
      const { download_url: signedUrl } = await api.get(`project/${projectId}/export/download`);
      if (!signedUrl) throw new Error('failed to retrieve a valid download URL from the server.');
      const extractDir = path.join(vault.vaultPath, projectName);
      unzipInto(await downloadFile(signedUrl, signal), extractDir);
      spinner.succeed(`extraction complete! knowledge graph ready at: ${chalk.cyan(extractDir)}\n`);
    });
  } finally {
    spinner.stop();
  }
}

async function waitForExport(api: ApiClient, projectId: string, signal: AbortSignal): Promise<void> {
  const bar = new cliProgress.SingleBar({
    format: `${chalk.magenta('vault exploration')} |${chalk.magenta('{bar}')}| {percentage}% | {step}`,
    barCompleteChar: '\u2588',
    barIncompleteChar: '\u2591',
    hideCursor: true,
  });
  bar.start(100, 0, { step: 'preparing...' });

  try {
    while (true) {
      await sleep(POLL_INTERVAL_MS, signal);
      const { status, progress, message, error, failed_notes: failedNotes } = await api.get(`project/${projectId}/export/status`);
      bar.update(progress || 0, { step: (message || 'processing...').toLowerCase() });

      if (status === 'failed') throw new Error(`export failed: ${error || 'unknown error'}`);
      if (status === 'complete') {
        bar.stop();
        console.log(failedNotes ? chalk.yellow(`⚠ ${message}`) : chalk.green('✔ obsidian export ready.'));
        return;
      }
    }
  } finally {
    // a bar left running keeps the process alive and draws over the next prompt
    bar.stop();
  }
}
