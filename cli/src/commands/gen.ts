import { Command } from 'commander';
import chalk from 'chalk';
import fs from 'node:fs';
import path from 'node:path';
import cliProgress from 'cli-progress';
import { createApiClient, type ApiClient } from '../utils/client.js';
import { getConfig } from '../utils/config.js';
import { assertPdf, resolvePath } from '../utils/files.js';
import { requireLLMKey } from '../utils/llmKey.js';
import { sleep } from '../utils/sleep.js';
import { explainStop, reportError, stoppable } from '../utils/terminal.js';
import { uploadPdf } from '../utils/transfer.js';
import { exportVault, resumeCommand, type VaultTarget } from '../utils/vault.js';
import { createSpinner } from '../utils/spinner.js';

const POLL_INTERVAL_MS = 2000;
// no command downloads the graph of a project that already exists
const GRAPH_NEXT_STEP = "if you're signed in, you can see the graph on the brainlattice website once it's done.";

export const genCommand = new Command('gen')
  .description('generate an Obsidian vault from a local PDF')
  .argument('<pdf_path>', 'path to the local pdf file')
  .option('-v, --vault <vault_path>', 'destination obsidian vault')
  .option('--graph-only', 'only export the graph.json file (import the json to scratchpad on brainlattice web to visualize)')
  .action(async (pdfPathRaw, options) => {
    try {
      console.log(chalk.bold.blue('\nbrainlattice generate\n'));

      const config = getConfig();
      requireLLMKey(config);

      const pdfPath = resolvePath(pdfPathRaw);
      assertPdf(pdfPath);

      const vaultPathRaw = options.vault || config.default_vault;
      if (!options.graphOnly && !vaultPathRaw) {
        throw new Error('no vault path specified. provide --vault or set a default via `brainlattice config`.');
      }

      const vault = options.graphOnly ? null : { vaultPath: resolvePath(vaultPathRaw), isDefaultVault: !options.vault };
      await stoppable((signal) => generate(createApiClient(signal), pdfPath, vault, signal));
    } catch (error) {
      reportError(error);
    }
  });

/** without a vault, saves only graph.json in the current folder */
async function generate(api: ApiClient, pdfPath: string, vault: VaultTarget | null, signal: AbortSignal): Promise<void> {
  const filename = path.basename(pdfPath);
  const projectName = filename.replace(/\.pdf$/i, '');
  const spinner = createSpinner({ text: `requesting upload slot for ${chalk.cyan(filename)}...` }).start();
  try {
    const slot = await explainStop(signal, 'stopped before processing started. nothing is running.', async () => {
      const uploadSlot = await api.postWithLLMKey('ingest/request-upload', { filename });
      spinner.succeed('upload slot acquired.');

      spinner.start(`uploading ${chalk.cyan(filename)}...`);
      await uploadPdf(uploadSlot.upload_url, fs.readFileSync(pdfPath), signal);
      spinner.succeed('uploaded successfully.');
      return uploadSlot;
    });
    const projectId: string = slot.project_id;

    spinner.start('finalizing ingestion...');
    const { job_id: jobId } = await explainStop(
      signal,
      'stopped, but the server may have started processing the pdf. `brainlattice list` shows whether it did.',
      () => api.postWithLLMKey('ingest/finalize-upload', { project_id: projectId, s3_key: slot.s3_key, filename }),
    );
    spinner.succeed('ingestion finalized.');

    const nextStep = vault
      ? `when \`brainlattice list\` shows it as complete, run ${resumeCommand(projectId, vault)} to get the vault.`
      : GRAPH_NEXT_STEP;
    await explainStop(signal, `stopped waiting, but the server is still processing the pdf. ${nextStep}`, () =>
      waitForExtraction(api, jobId, signal),
    );

    if (!vault) {
      spinner.start('downloading graph.json...');
      const graph = await explainStop(signal, `stopped before the graph was saved. ${GRAPH_NEXT_STEP}`, () =>
        api.get(`project/${projectId}/graph`),
      );
      const outPath = path.resolve(process.cwd(), `${projectName}_graph.json`);
      fs.writeFileSync(outPath, JSON.stringify(graph, null, 2), 'utf-8');
      spinner.succeed(`saved graph to ${outPath}\n`);
      return;
    }

    await exportVault(api, projectId, projectName, vault, signal);
  } finally {
    // a spinner left running keeps the process alive and draws over the next prompt
    spinner.stop();
  }
}

async function waitForExtraction(api: ApiClient, jobId: string, signal: AbortSignal): Promise<void> {
  const bar = new cliProgress.SingleBar({
    format: `${chalk.blue('graph extraction')} |${chalk.cyan('{bar}')}| {percentage}% | {step}`,
    barCompleteChar: '\u2588',
    barIncompleteChar: '\u2591',
    hideCursor: true
  });
  bar.start(100, 0, { step: 'initializing...' });

  try {
    while (true) {
      await sleep(POLL_INTERVAL_MS, signal);
      const { status, progress, metadata, result } = await api.get(`ingest/status/${jobId}`);
      bar.update(progress || 0, { step: (metadata?.message || 'processing...').toLowerCase() });

      if (status === 'failed') throw new Error(`remote processing failed: ${result?.error || 'unknown error'}`);
      if (status === 'completed') {
        bar.update(100, { step: 'done' });
        bar.stop();
        printGraphSummary(result);
        return;
      }
    }
  } finally {
    bar.stop();
  }
}

function printGraphSummary(result: any): void {
  const nodes: any[] = result?.graph_preview?.nodes ?? [];
  const linksCount = nodes.reduce((total, node) => total + (node.outbound_links?.length ?? 0), 0);

  console.log(chalk.green('✔ graph extraction complete!'));
  console.log(chalk.gray(`  └─ nodes:   ${chalk.white(result?.graph_nodes ?? 0)}`));
  console.log(chalk.gray(`  └─ links:   ${chalk.white(linksCount)}\n`));
}
