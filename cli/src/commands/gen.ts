import { Command } from 'commander';
import fs from 'node:fs';
import path from 'node:path';
import { createApiClient, type ApiClient } from '../utils/client.js';
import { getConfig } from '../utils/config.js';
import { assertPdf, resolvePath } from '../utils/files.js';
import { requireLLMKey } from '../utils/llmKey.js';
import { missingParts } from '../utils/projects.js';
import type { IngestJob, IngestResult, StartedIngest, UploadSlot } from '../utils/replies.js';
import { sleep } from '../utils/sleep.js';
import { explainStop, reportError, stoppable } from '../utils/terminal.js';
import { uploadPdf } from '../utils/transfer.js';
import { formatElapsed, step } from '../utils/spinner.js';
import { closeRail, done, midSentence, openRail, warn } from '../utils/ui.js';
import {
  baseName,
  chooseVault,
  confirmReplace,
  displayPath,
  exportVault,
  resumeCommand,
  type VaultTarget,
} from '../utils/vault.js';

const STOPPED_EARLY = 'Stopped before processing started. Nothing is running.';
const ABANDON_TIMEOUT_MS = 5000;
const POLL_INTERVAL_MS = 2000;
// no command downloads the graph of a project that already exists
const GRAPH_NEXT_STEP = "If you're signed in, you can see the graph on the BrainLattice website once it's done.";

const COMPLETE = 100;
// the progress the backend reports as each stage ends
const EXTRACTION_STAGES = [
  { active: 'Reading the PDF', finished: 'Read the PDF', doneAt: 40 },
  { active: 'Indexing the text', finished: 'Indexed the text', doneAt: 60 },
  { active: 'Finding concepts', finished: 'Found the concepts', doneAt: 80 },
  { active: 'Linking concepts', finished: 'Linked the concepts', doneAt: COMPLETE },
];

export const genCommand = new Command('gen')
  .description('Generate an Obsidian vault from a local PDF')
  .argument('<pdf_path>', 'Path to the local PDF file')
  .option('-v, --vault <vault_path>', 'Destination Obsidian vault')
  .option('--graph-only', 'Only save the graph as a JSON file')
  .action(async (pdfPathRaw, options) => {
    try {
      const config = getConfig();
      requireLLMKey(config);

      const pdfPath = resolvePath(pdfPathRaw);
      assertPdf(pdfPath);

      const vault = options.graphOnly ? null : chooseVault(options.vault, config.default_vault);
      openRail(path.basename(pdfPath));
      if (vault && !(await confirmReplace(path.basename(pdfPath), vault))) return;
      await stoppable((signal) => generate(createApiClient(signal), pdfPath, vault, signal));
    } catch (error) {
      reportError(error);
    }
  });

/** without a vault, saves only graph.json in the current folder */
async function generate(
  api: ApiClient,
  pdfPath: string,
  vault: VaultTarget | null,
  signal: AbortSignal,
): Promise<void> {
  const startedAt = performance.now();
  const filename = path.basename(pdfPath);

  const { projectId, jobId } = await step('Uploading the PDF', 'Uploaded the PDF', () =>
    upload(api, pdfPath, filename, signal),
  );

  const nextStep = vault
    ? `When \`brainlattice list\` shows it as complete, run ${resumeCommand(projectId, vault)} to get the vault.`
    : GRAPH_NEXT_STEP;
  const result = await explainStop(
    signal,
    `Stopped waiting, but the server is still processing the PDF. ${nextStep}`,
    () => waitForExtraction(api, jobId, signal),
  );
  done(describeGraph(result));
  const missing = missingParts(result?.failed_chunks, result?.extraction_chunks);
  if (missing) warn(`${missing}, so some concepts may be missing. Upload the PDF again to retry.`);

  if (vault) return exportVault(api, projectId, filename, vault, signal, startedAt);

  const outPath = path.resolve(process.cwd(), `${baseName(filename)}_graph.json`);
  await step('Saving the graph', 'Saved the graph', () =>
    explainStop(signal, `Stopped before the graph was saved. ${GRAPH_NEXT_STEP}`, async () => {
      const graph = await api.get<unknown>(`project/${projectId}/graph`);
      fs.writeFileSync(outPath, JSON.stringify(graph, null, 2), 'utf-8');
    }),
  );
  closeRail(`Graph ready in ${formatElapsed(startedAt)}`, displayPath(outPath));
}

async function upload(
  api: ApiClient,
  pdfPath: string,
  filename: string,
  signal: AbortSignal,
): Promise<{ projectId: string; jobId: string }> {
  const pdf = fs.readFileSync(pdfPath);
  const slot = await explainStop(signal, STOPPED_EARLY, () =>
    api.postWithLLMKey<UploadSlot>('ingest/request-upload', { filename }),
  );
  const projectId = slot.project_id;
  try {
    await explainStop(signal, STOPPED_EARLY, () => uploadPdf(slot.upload_url, pdf, signal));
    const { job_id: jobId } = await explainStop(
      signal,
      'Stopped, but the server may have started processing the PDF. `brainlattice list` shows whether it did.',
      () =>
        api.postWithLLMKey<StartedIngest>('ingest/finalize-upload', {
          project_id: projectId,
          s3_key: slot.s3_key,
          filename,
        }),
    );
    return { projectId, jobId };
  } catch (error) {
    // not awaited, so the reason shows at once; if this fails, the server gives up on the upload after 10 minutes
    api.post('ingest/abandon-upload', { project_id: projectId }, ABANDON_TIMEOUT_MS).catch(() => {});
    throw error;
  }
}

async function waitForExtraction(api: ApiClient, jobId: string, signal: AbortSignal): Promise<IngestResult | null> {
  let job: IngestJob = { status: 'pending', progress: 0, metadata: {}, result: null };
  for (const { active, finished, doneAt } of EXTRACTION_STAGES) {
    if (job.progress >= doneAt) continue;
    await step(active, finished, async (relabel) => {
      while (job.progress < doneAt) {
        await sleep(POLL_INTERVAL_MS, signal);
        job = await api.get<IngestJob>(`ingest/status/${jobId}`);
        if (job.status === 'failed')
          throw new Error(`the PDF could not be processed: ${job.result?.error || 'unknown error'}`);
        if (job.status === 'completed') job.progress = COMPLETE;
        const message = job.metadata?.message;
        relabel(message ? `${active}, ${midSentence(message)}` : active);
      }
    });
  }
  return job.result;
}

const count = (amount: number, noun: string): string => `${amount} ${noun}${amount === 1 ? '' : 's'}`;

function describeGraph(result: IngestResult | null): string {
  const nodes = result?.graph_preview?.nodes ?? [];
  const links = nodes.reduce((total, node) => total + (node.outbound_links?.length ?? 0), 0);
  return `${count(result?.graph_nodes ?? 0, 'concept')}, ${count(links, 'link')}`;
}
