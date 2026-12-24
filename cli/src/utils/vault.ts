import chalk from 'chalk';
import cliProgress from 'cli-progress';
import fs from 'node:fs';
import ora from 'ora';
import path from 'node:path';
import type { ApiClient } from './client.js';
import { sleep } from './sleep.js';
import { downloadFile } from './transfer.js';
import { unzipInto } from './unzip.js';

const POLL_INTERVAL_MS = 2000;

/** exports a project on the backend, then downloads the vault and unpacks it into vaultPath/projectName */
export async function exportVault(api: ApiClient, projectId: string, projectName: string, vaultPath: string): Promise<void> {
  const spinner = ora('triggering obsidian vault export...').start();
  try {
    const trigger = await api.postWithLLMKey(`project/${projectId}/export/obsidian`);
    spinner.succeed(trigger.already_running ? 'an export is already running, waiting for it.' : 'obsidian export triggered.');

    await waitForExport(api, projectId);

    spinner.start('downloading vault zip...');
    const { download_url: signedUrl } = await api.get(`project/${projectId}/export/download`);
    if (!signedUrl) throw new Error('failed to retrieve a valid download URL from the server.');
    const archive = await downloadFile(signedUrl);

    fs.mkdirSync(vaultPath, { recursive: true });
    fs.writeFileSync(path.join(vaultPath, `${projectName}.zip`), archive);
    spinner.succeed(`downloaded ${chalk.cyan(projectName + '.zip')}.`);

    const extractDir = path.join(vaultPath, projectName);
    spinner.start(`extracting into ${chalk.cyan(projectName + '/')}...`);
    unzipInto(archive, extractDir);
    spinner.succeed(`extraction complete! knowledge graph ready at: ${chalk.cyan(extractDir)}\n`);
  } finally {
    spinner.stop();
  }
}

async function waitForExport(api: ApiClient, projectId: string): Promise<void> {
  const bar = new cliProgress.SingleBar({
    format: `${chalk.magenta('vault exploration')} |${chalk.magenta('{bar}')}| {percentage}% | {step}`,
    barCompleteChar: '\u2588',
    barIncompleteChar: '\u2591',
    hideCursor: true,
  });
  bar.start(100, 0, { step: 'preparing...' });

  try {
    while (true) {
      await sleep(POLL_INTERVAL_MS);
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
