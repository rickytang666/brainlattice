import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ApiClient } from './client.js';
import { resolvePath } from './files.js';
import { shortId } from './projects.js';
import { confirm } from './prompts.js';
import type { ExportStatus, StartedExport, VaultDownload } from './replies.js';
import { sleep } from './sleep.js';
import { canPrompt, explainStop } from './terminal.js';
import { downloadFile } from './transfer.js';
import { formatElapsed, loading, step } from './spinner.js';
import { closeRail, done, midSentence, warn } from './ui.js';
import { unzipInto } from './unzip.js';

const POLL_INTERVAL_MS = 2000;

export interface VaultTarget {
  vaultPath: string;
  // false when it came from --vault, which the command to pick up again must then repeat
  isDefaultVault: boolean;
}

/** the --vault folder, or else the saved default */
export function chooseVault(vaultOption?: string, defaultVault?: string): VaultTarget {
  const vaultPathRaw = vaultOption || defaultVault;
  if (!vaultPathRaw) {
    throw new Error('no vault path specified. Pass --vault or set a default with `brainlattice config`.');
  }
  return { vaultPath: resolvePath(vaultPathRaw), isDefaultVault: !vaultOption };
}

/** the command that gets a project's vault after ctrl+c stopped this one */
export function resumeCommand(projectId: string, { vaultPath, isDefaultVault }: VaultTarget): string {
  return `\`brainlattice export ${shortId(projectId)}${isDefaultVault ? '' : ` --vault "${vaultPath}"`}\``;
}

export function displayPath(fullPath: string): string {
  const home = os.homedir() + path.sep;
  return fullPath.startsWith(home) ? `~${path.sep}${fullPath.slice(home.length)}` : fullPath;
}

/** a title is the uploaded file's name until someone renames the project on the website */
export function baseName(title: string): string {
  // windows allows none of these in a folder name, nor a dot at the end; slashes and ".." would also leave the vault
  const name = title
    .trim()
    .replace(/\.pdf$/i, '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/[. ]+$/, '');
  return name || 'untitled';
}

const vaultFolder = (title: string, { vaultPath }: VaultTarget): string => path.join(vaultPath, baseName(title));

/** asks before a vault replaces notes in an existing folder; call it before anything the user pays for */
export async function confirmReplace(title: string, vault: VaultTarget): Promise<boolean> {
  const folder = vaultFolder(title, vault);
  if (!fs.existsSync(folder) || fs.readdirSync(folder).length === 0) return true;

  if (!canPrompt()) {
    throw new Error(
      `${displayPath(folder)} already exists, and there is no terminal to ask before replacing its notes. Move it, or pick another vault with --vault.`,
    );
  }
  warn(
    `${displayPath(folder)} already exists. Notes with the same names will be replaced, along with any edits you made to them.`,
  );
  if (await confirm('Replace them?')) return true;
  closeRail('Nothing was changed');
  return false;
}

/** exports a project on the backend, then downloads the vault and unpacks it into the project's folder in the vault */
export async function exportVault(
  api: ApiClient,
  projectId: string,
  title: string,
  vault: VaultTarget,
  signal: AbortSignal,
  startedAt = performance.now(),
): Promise<void> {
  const resume = resumeCommand(projectId, vault);
  const { already_running: isAlreadyRunning } = await loading('Starting the export', () =>
    explainStop(
      signal,
      `Stopped, but the server may already be writing the notes. Run ${resume} to get the vault.`,
      () => api.postWithLLMKey<StartedExport>(`project/${projectId}/export/obsidian`),
    ),
  );
  if (isAlreadyRunning) done('An export was already running, so this waits for it');

  const { failed_notes: failedNotes, total_notes: totalNotes } = await step(
    'Writing notes',
    'Wrote the notes',
    (relabel) =>
      explainStop(
        signal,
        `Stopped waiting, but the server is still writing the notes. Run ${resume} to get the vault.`,
        () => waitForExport(api, projectId, relabel, signal),
      ),
  );
  if (failedNotes) warn(`${failedNotes} of ${totalNotes} notes could not be written. ${resume} tries them again.`);

  const extractDir = vaultFolder(title, vault);
  await step('Saving the vault', 'Saved the vault', () =>
    explainStop(signal, `Stopped before the vault was saved. Run ${resume} to get it.`, async () => {
      const { download_url: signedUrl } = await api.get<VaultDownload>(`project/${projectId}/export/download`);
      if (!signedUrl) throw new Error('the server sent no download link for the vault.');
      unzipInto(await downloadFile(signedUrl, signal), extractDir);
    }),
  );
  closeRail(`Vault ready in ${formatElapsed(startedAt)}`, displayPath(extractDir));
}

async function waitForExport(
  api: ApiClient,
  projectId: string,
  relabel: (text: string) => void,
  signal: AbortSignal,
): Promise<ExportStatus> {
  while (true) {
    await sleep(POLL_INTERVAL_MS, signal);
    const exported = await api.get<ExportStatus>(`project/${projectId}/export/status`);
    if (exported.status === 'failed') throw new Error(`vault export failed: ${exported.error || 'unknown error'}`);
    if (exported.status === 'complete') return exported;
    const count = exported.message?.match(/\d+\/\d+/)?.[0];
    if (count) relabel(`Writing notes ${count}`);
    if (exported.retrying && exported.message) relabel(`Writing notes, ${midSentence(exported.message)}`);
  }
}
