import os from 'node:os';
import path from 'node:path';
import type { ApiClient } from './client.js';
import { shortId } from './projects.js';
import { sleep } from './sleep.js';
import { explainStop } from './terminal.js';
import { downloadFile } from './transfer.js';
import { formatElapsed, loading, step } from './spinner.js';
import { closeRail, done, warn } from './ui.js';
import { unzipInto } from './unzip.js';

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

export function displayPath(fullPath: string): string {
  const home = os.homedir() + path.sep;
  return fullPath.startsWith(home) ? `~${path.sep}${fullPath.slice(home.length)}` : fullPath;
}

/** exports a project on the backend, then downloads the vault and unpacks it into a projectName folder in the vault */
export async function exportVault(
  api: ApiClient,
  projectId: string,
  projectName: string,
  vault: VaultTarget,
  signal: AbortSignal,
  startedAt = performance.now(),
): Promise<void> {
  const resume = resumeCommand(projectId, vault);
  const { already_running: isAlreadyRunning } = await loading('Starting the export', () =>
    explainStop(
      signal,
      `Stopped, but the server may already be writing the notes. Run ${resume} to get the vault.`,
      () => api.postWithLLMKey(`project/${projectId}/export/obsidian`),
    ),
  );
  if (isAlreadyRunning) done('An export was already running, so this waits for it');

  const { failed_notes: failedNotes, total_notes: totalNotes } = await step('Writing notes', 'Wrote the notes', (relabel) =>
    explainStop(
      signal,
      `Stopped waiting, but the server is still writing the notes. Run ${resume} to get the vault.`,
      () => waitForExport(api, projectId, relabel, signal),
    ),
  );
  if (failedNotes) warn(`${failedNotes} of ${totalNotes} notes could not be written. ${resume} tries them again and saves a new copy.`);

  const extractDir = path.join(vault.vaultPath, projectName);
  await step('Saving the vault', 'Saved the vault', () =>
    explainStop(signal, `Stopped before the vault was saved. Run ${resume} to get it.`, async () => {
      const { download_url: signedUrl } = await api.get(`project/${projectId}/export/download`);
      if (!signedUrl) throw new Error('the server sent no download link for the vault.');
      unzipInto(await downloadFile(signedUrl, signal), extractDir);
    }),
  );
  closeRail(`Vault ready in ${formatElapsed(startedAt)}`, displayPath(extractDir));
}

async function waitForExport(api: ApiClient, projectId: string, relabel: (text: string) => void, signal: AbortSignal): Promise<any> {
  while (true) {
    await sleep(POLL_INTERVAL_MS, signal);
    const exported = await api.get(`project/${projectId}/export/status`);
    if (exported.status === 'failed') throw new Error(`vault export failed: ${exported.error || 'unknown error'}`);
    if (exported.status === 'complete') return exported;
    const count = exported.message?.match(/\d+\/\d+/)?.[0];
    if (count) relabel(`Writing notes ${count}`);
    if (exported.retrying) relabel(`Writing notes, ${exported.message}`);
  }
}
