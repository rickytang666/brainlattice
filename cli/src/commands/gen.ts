import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import fs from 'node:fs';
import path from 'node:path';
import cliProgress from 'cli-progress';
import { createApiClient, type ApiClient } from '../utils/client.js';
import { getConfig } from '../utils/config.js';
import { requireLLMKey } from '../utils/llmKey.js';
import { sleep } from '../utils/sleep.js';
import { uploadPdf } from '../utils/transfer.js';
import { exportVault } from '../utils/vault.js';
import os from 'node:os';

const POLL_INTERVAL_MS = 2000;

export const genCommand = new Command('gen')
  .description('generate an Obsidian vault from a local PDF')
  .argument('<pdf_path>', 'path to the local pdf file')
  .option('-v, --vault <vault_path>', 'destination obsidian vault')
  .option('--graph-only', 'only export the graph.json file (import the json to scratchpad on brainlattice web to visualize)')
  .option('--mock', 'simulate the process without making api calls (for testing purposes)')
  .action(async (pdfPath, options) => {
    try {
      console.log(chalk.bold.blue('\nbrainlattice generate\n'));

      const config = getConfig();
      requireLLMKey(config);

      const absolutePdfPath = path.resolve(pdfPath.replace('~', os.homedir()));
      if (!fs.existsSync(absolutePdfPath)) {
        throw new Error(`file not found: ${absolutePdfPath}`);
      }

      const vaultPathRaw = options.vault || config.default_vault;
      if (!options.graphOnly && !vaultPathRaw) {
        throw new Error('no vault path specified. provide --vault or set a default via `brainlattice config init`.');
      }

      const vaultPath = vaultPathRaw ? path.resolve(vaultPathRaw.replace('~', os.homedir())) : '';

      const api = createApiClient();
      const filename = path.basename(absolutePdfPath);

      if (options.mock) {
        console.log(chalk.yellow('running in mock mode - no tokens will be used\n'));
        
        // mock upload
        const spinner = ora(`[mock] uploading ${chalk.cyan(filename)}...`).start();
        await sleep(1500);
        spinner.succeed(`[mock] uploaded successfully.`);

        // mock extraction
        const extractionBar = new cliProgress.SingleBar({
          format: `${chalk.blue('graph extraction')} |${chalk.cyan('{bar}')}| {percentage}% | {step}`,
          barCompleteChar: '\u2588',
          barIncompleteChar: '\u2591',
          hideCursor: true
        });
        extractionBar.start(100, 0, { step: 'initializing...' });
        for (let i = 0; i <= 100; i += 10) {
          await sleep(500);
          extractionBar.update(i, { step: i < 50 ? 'extracting text...' : (i < 90 ? 'building graph...' : 'done') });
        }
        extractionBar.stop();
        console.log(chalk.green('✔ [mock] graph extraction complete!'));
        console.log(chalk.gray(`  └─ nodes:   ${chalk.white(142)}`));
        console.log(chalk.gray(`  └─ links:   ${chalk.white(489)}\n`));

        if (options.graphOnly) {
          const outPath = path.resolve(process.cwd(), `${filename.replace('.pdf', '')}_graph_mock.json`);
          fs.writeFileSync(outPath, JSON.stringify({ mock: true, nodes: [], edges: [] }, null, 2));
          console.log(chalk.green(`✔ [mock] saved mock graph to ${outPath}\n`));
          return;
        }

        // mock export
        console.log(chalk.gray('triggering obsidian vault export...'));
        const exportBar = new cliProgress.SingleBar({
          format: `${chalk.magenta('vault exploration')} |${chalk.magenta('{bar}')}| {percentage}% | {step}`,
          barCompleteChar: '\u2588',
          barIncompleteChar: '\u2591',
          hideCursor: true
        });
        exportBar.start(100, 0, { step: 'preparing...' });
        for (let i = 0; i <= 100; i += 20) {
          await sleep(600);
          exportBar.update(i, { step: i < 50 ? 'generating notes...' : 'packing canvas...' });
        }
        exportBar.stop();
        console.log(chalk.green('✔ [mock] obsidian export ready.'));

        // mock file ops
        const projectName = filename.replace('.pdf', '');
        const targetZipPath = path.join(vaultPath, `${projectName}.zip`);
        const extractDir = path.join(vaultPath, projectName);

        spinner.start(`[mock] creating ${chalk.cyan(projectName + '.zip')}...`);
        await sleep(1000);

        if (!fs.existsSync(extractDir)) {
          fs.mkdirSync(extractDir, { recursive: true });
        }
        
        // dummy zip for ui
        fs.writeFileSync(targetZipPath, 'mock zip content');
        fs.writeFileSync(path.join(extractDir, 'Mock Note.md'), `# Mock Note\nGenerated via brainlattice --mock mode.`);
        
        spinner.succeed(`[mock] extraction complete! check ${chalk.cyan(extractDir)} for the notes.\n`);
        return;
      }

      await generate(api, { pdfPath: absolutePdfPath, filename, vaultPath, graphOnly: Boolean(options.graphOnly) });
    } catch (error: any) {
      console.error(chalk.red(`\n✖ error: ${error.message}`));
      process.exitCode = 1;
    }
  });

interface GenerateOptions {
  pdfPath: string;
  filename: string;
  vaultPath: string;
  graphOnly: boolean;
}

async function generate(api: ApiClient, { pdfPath, filename, vaultPath, graphOnly }: GenerateOptions): Promise<void> {
  const projectName = filename.replace('.pdf', '');
  const spinner = ora(`requesting upload slot for ${chalk.cyan(filename)}...`).start();
  try {
    const slot = await api.postWithLLMKey('ingest/request-upload', { filename });
    spinner.succeed('upload slot acquired.');

    spinner.start(`uploading ${chalk.cyan(filename)}...`);
    await uploadPdf(slot.upload_url, fs.readFileSync(pdfPath));
    spinner.succeed('uploaded successfully.');

    spinner.start('finalizing ingestion...');
    const job = await api.postWithLLMKey('ingest/finalize-upload', { project_id: slot.project_id, s3_key: slot.s3_key, filename });
    spinner.succeed('ingestion finalized.');

    await waitForExtraction(api, job.job_id);

    if (graphOnly) {
      spinner.start('downloading graph.json...');
      const graph = await api.get(`project/${slot.project_id}/graph`);
      const outPath = path.resolve(process.cwd(), `${projectName}_graph.json`);
      fs.writeFileSync(outPath, JSON.stringify(graph, null, 2), 'utf-8');
      spinner.succeed(`saved graph to ${outPath}\n`);
      return;
    }

    await exportVault(api, slot.project_id, projectName, vaultPath);
  } finally {
    // a spinner left running keeps the process alive and draws over the next prompt
    spinner.stop();
  }
}

async function waitForExtraction(api: ApiClient, jobId: string): Promise<void> {
  const bar = new cliProgress.SingleBar({
    format: `${chalk.blue('graph extraction')} |${chalk.cyan('{bar}')}| {percentage}% | {step}`,
    barCompleteChar: '\u2588',
    barIncompleteChar: '\u2591',
    hideCursor: true
  });
  bar.start(100, 0, { step: 'initializing...' });

  try {
    while (true) {
      await sleep(POLL_INTERVAL_MS);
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
