import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { captureOutput, KEY, project, run, startApi, useTerminal, writeConfig, type Reply } from './helpers.js';

const prompts = vi.hoisted(() => ({ choose: vi.fn(), confirm: vi.fn() }));
vi.mock('../src/utils/prompts.js', () => prompts);

const pdf = () => path.join(os.homedir(), 'doc.pdf');
const vault = () => path.join(os.homedir(), 'vault');

const extracted = {
  status: 'completed',
  progress: 100,
  metadata: {},
  result: { graph_nodes: 2, graph_preview: { nodes: [{ outbound_links: ['a', 'b'] }, {}] } },
};
const exported = { status: 'complete', progress: 100, message: 'vault assembly complete.' };

function startBackend(
  replies: {
    projects?: unknown[];
    slot?: Reply;
    upload?: Reply;
    abandon?: Reply;
    job?: Reply[];
    export?: Reply[];
  } = {},
  onRequest?: (route: string) => void,
) {
  return startApi(
    (baseUrl) => ({
      'GET /api/projects/list': { body: replies.projects ?? [] },
      'POST /api/ingest/request-upload': replies.slot ?? {
        body: { upload_url: `${baseUrl}/storage/upload`, s3_key: 'key', project_id: 'p1' },
      },
      'PUT /storage/upload': replies.upload ?? { body: '' },
      'POST /api/ingest/finalize-upload': { body: { job_id: 'j1' } },
      'POST /api/ingest/abandon-upload': replies.abandon ?? { body: { success: true } },
      'GET /api/ingest/status/j1': replies.job ?? [
        { body: { status: 'processing', progress: 20, metadata: {}, result: null } },
        { body: extracted },
      ],
      'GET /api/project/p1/graph': { body: { nodes: [{ id: 'a' }] } },
      'POST /api/project/p1/export/obsidian': { body: { success: true, already_running: false } },
      'GET /api/project/p1/export/status': replies.export ?? [
        { body: { status: 'pending', progress: 0 } },
        { body: exported },
      ],
      'GET /api/project/p1/export/download': { body: { download_url: `${baseUrl}/storage/vault.zip` } },
      'GET /storage/vault.zip': { body: zipSync({ 'Note.md': strToU8('hello') }) },
    }),
    onRequest,
  );
}

async function genFrom(pdfPath: string, ...args: string[]) {
  const output = captureOutput();
  const { genCommand } = await import('../src/commands/gen.js');
  await run(genCommand, pdfPath, ...args);
  return output();
}

const gen = (...args: string[]) => genFrom(pdf(), ...args);

beforeEach(() => {
  writeConfig({ ...KEY, default_vault: vault() });
  fs.writeFileSync(pdf(), '%PDF-test');
});

describe('gen', () => {
  it('uploads the pdf, waits for both steps and unpacks the vault', async () => {
    const api = await startBackend();
    const output = await gen();

    expect(process.exitCode).toBeUndefined();
    expect(fs.readFileSync(path.join(vault(), 'doc', 'Note.md'), 'utf-8')).toBe('hello');
    expect(output).toContain('2 concepts, 2 links');
    expect(output).toMatch(/Vault ready in \d+s\n\s+~\/vault\/doc$/);

    const [slot, upload, finalize] = api.requests;
    expect(slot.headers).toMatchObject({ 'x-llm-provider': 'anthropic', 'x-llm-api-key': 'sk-ant-test' });
    expect(JSON.parse(slot.body.toString())).toEqual({ filename: 'doc.pdf' });
    expect(upload.body.toString()).toBe('%PDF-test');
    expect(upload.headers['content-type']).toBe('application/pdf');
    expect(upload.headers['content-length']).toBe('9');
    expect(JSON.parse(finalize.body.toString())).toEqual({ project_id: 'p1', s3_key: 'key', filename: 'doc.pdf' });
  });

  it('sends the api key only to start the upload, extraction and export', async () => {
    const api = await startBackend();
    await gen();
    expect(api.sentWithKey()).toEqual([
      'POST /api/ingest/request-upload',
      'POST /api/ingest/finalize-upload',
      'POST /api/project/p1/export/obsidian',
    ]);
  });

  it('never sends the api key or login token to storage', async () => {
    writeConfig({ ...KEY, default_vault: vault(), session_token: 'token' });
    const api = await startBackend();
    await gen();
    const toStorage = api.requests.filter((r) => r.path.startsWith('/storage'));
    expect(toStorage).toHaveLength(2);
    for (const { headers } of toStorage) {
      expect(headers['x-llm-api-key']).toBeUndefined();
      expect(headers.authorization).toBeUndefined();
    }
  });

  it('saves only the graph with --graph-only', async () => {
    vi.spyOn(process, 'cwd').mockReturnValue(os.homedir());
    const api = await startBackend();
    await gen('--graph-only');
    const saved = fs.readFileSync(path.join(os.homedir(), 'doc_graph.json'), 'utf-8');
    expect(JSON.parse(saved)).toEqual({ nodes: [{ id: 'a' }] });
    expect(api.sent()).not.toContain('POST /api/project/p1/export/obsidian');
    expect(api.sentWithKey()).not.toContain('GET /api/project/p1/graph');
  });

  it.each([
    [
      'a rejected key',
      { slot: { status: 400, body: { detail: 'anthropic rejected this api key.' } } },
      'Anthropic rejected this api key. (HTTP 400)',
    ],
    ['a failed upload', { upload: { status: 403, body: '' } }, 'Could not upload the PDF (HTTP 403)'],
    [
      'a failed extraction',
      { job: [{ body: { status: 'failed', metadata: {}, result: { error: 'no text in this pdf' } } }] },
      'The PDF could not be processed: no text in this pdf',
    ],
    [
      'a failed export',
      { export: [{ body: { status: 'failed', error: 'daily quota reached' } }] },
      'Vault export failed: daily quota reached',
    ],
    ['an html error page', { slot: { status: 502, body: '<html>' } }, 'Request failed (HTTP 502)'],
  ])('shows the reason and exits 1 after %s', async (_name, replies, reason) => {
    await startBackend(replies);
    expect(await gen()).toContain(reason);
    expect(process.exitCode).toBe(1);
  });

  it('names each step the backend goes through, without repeating skipped ones', async () => {
    const at = (progress: number) => ({ body: { status: 'processing', progress, metadata: {}, result: null } });
    await startBackend({ job: [at(20), at(40), at(80), { body: extracted }] });
    const steps = [...(await gen()).matchAll(/◇ {2}(.+) \[\d+s\]/g)].map(([, name]) => name);
    expect(steps).toEqual([
      'Uploaded the PDF',
      'Read the PDF',
      'Indexed the text',
      'Linked the concepts',
      'Wrote the notes',
      'Saved the vault',
    ]);
  });

  it.each(['Lecture Notes (Week 1).pdf', 'Équations_数学.PDF', 'v1.2-final.pdf', 'what?.pdf', '.pdf'])(
    'saves %s where export saves it',
    async (filename) => {
      fs.writeFileSync(path.join(os.homedir(), filename), '%PDF-test');
      await startBackend({ projects: [project('p1', filename)] });
      await genFrom(path.join(os.homedir(), filename));
      const [folder] = fs.readdirSync(vault());
      fs.rmSync(path.join(vault(), folder, 'Note.md'));

      const { exportCommand } = await import('../src/commands/export.js');
      await run(exportCommand, 'p1');
      expect(fs.readdirSync(vault())).toEqual([folder]);
      expect(fs.readdirSync(path.join(vault(), folder))).toEqual(['Note.md']);
    },
  );

  it('uploads nothing when the answer is to keep the notes already there', async () => {
    useTerminal(true);
    prompts.confirm.mockResolvedValueOnce(false);
    const note = path.join(vault(), 'doc', 'Note.md');
    fs.mkdirSync(path.dirname(note), { recursive: true });
    fs.writeFileSync(note, 'my edits');
    const api = await startBackend();
    expect(await gen()).toContain('Nothing was changed');
    expect(fs.readFileSync(note, 'utf-8')).toBe('my edits');
    expect(api.requests).toEqual([]);
  });

  it.each([
    [
      'Reading the PDF',
      {
        job: [
          {
            body: {
              status: 'processing',
              progress: 20,
              metadata: { message: 'Retrying after a temporary error' },
              result: null,
            },
          },
          { body: { status: 'failed', metadata: {}, result: { error: 'Timed out' } } },
        ],
      },
    ],
    [
      'Writing notes',
      {
        export: [
          { body: { status: 'generating', message: 'Retrying after a temporary error', retrying: true } },
          { body: { status: 'failed', error: 'Timed out' } },
        ],
      },
    ],
  ])('adds the server\'s retry notice to "%s" in lowercase', async (label, replies) => {
    await startBackend(replies);
    expect(await gen()).toContain(`${label}, retrying after a temporary error [`);
  });

  it.each([
    ['the vault', []],
    ['only the graph', ['--graph-only']],
  ])('says when some parts of the pdf failed, and still saves %s', async (_name, args) => {
    vi.spyOn(process, 'cwd').mockReturnValue(os.homedir());
    const result = { ...extracted.result, extraction_chunks: 14, failed_chunks: 2 };
    await startBackend({ job: [{ body: { ...extracted, result } }] });
    const output = await gen(...args);
    expect(output).toMatch(
      /2 concepts, 2 links\n│\n▲ {2}2 of 14 parts couldn't be read, so some concepts may be missing\. Upload the PDF again to retry\.\n/,
    );
    expect(output).toMatch(/(Vault|Graph) ready in/);
    expect(process.exitCode).toBeUndefined();
  });

  it.each([
    ['every part worked', { extraction_chunks: 14, failed_chunks: 0 }],
    ['the server sends no counts', {}],
  ])('says nothing about parts when %s', async (_name, counts) => {
    await startBackend({ job: [{ body: { ...extracted, result: { ...extracted.result, ...counts } } }] });
    expect(await gen()).not.toMatch(/parts|undefined/);
  });

  it('says when some notes failed', async () => {
    const message = 'vault assembly complete. 1 of 3 notes failed to generate.';
    await startBackend({ export: [{ body: { ...exported, progress: 66, message, failed_notes: 1, total_notes: 3 } }] });
    expect(await gen()).toContain('1 of 3 notes could not be written');
    expect(process.exitCode).toBeUndefined();
  });

  it.each([
    ['during extraction', 'GET /api/ingest/status/j1', 'still processing the PDF'],
    ['while notes are written', 'GET /api/project/p1/export/status', 'still writing the notes'],
    ['during the download', 'GET /storage/vault.zip', 'Stopped before the vault was saved'],
  ])('says what is still running after ctrl+c %s', async (_name, route, message) => {
    await startBackend({}, (sent) => sent === route && process.emit('SIGINT'));
    const output = await gen();
    expect(output).toContain(message);
    expect(output).toContain('brainlattice export p1');
    expect(process.exitCode).toBe(130);
    expect(process.listenerCount('SIGINT')).toBe(0);
    expect(fs.existsSync(vault())).toBe(false);
  });

  it('repeats --vault in the command to pick up again', async () => {
    writeConfig(KEY);
    await startBackend({}, (sent) => sent === 'GET /api/ingest/status/j1' && process.emit('SIGINT'));
    expect(await gen('--vault', vault())).toContain(`brainlattice export p1 --vault "${vault()}"`);
  });

  it.each(['GET /api/ingest/status/j1', 'GET /api/project/p1/graph'])(
    'never suggests a paid export after ctrl+c with --graph-only at %s',
    async (route) => {
      await startBackend({}, (sent) => sent === route && process.emit('SIGINT'));
      const output = await gen('--graph-only');
      expect(output).toContain('see the graph on the BrainLattice website');
      expect(output).not.toContain('brainlattice export');
    },
  );

  it('starts no processing after ctrl+c during the upload', async () => {
    const api = await startBackend({}, (sent) => sent === 'PUT /storage/upload' && process.emit('SIGINT'));
    expect(await gen()).toContain('Nothing is running');
    expect(api.sent()).not.toContain('POST /api/ingest/finalize-upload');
    await vi.waitFor(() => expect(api.sent()).toContain('POST /api/ingest/abandon-upload'));
  });

  it.each([
    ['the server knows', { body: { success: true } }],
    ["the server can't be told", { status: 500, body: {} }],
  ])('shows why the upload failed when %s', async (_name, abandon) => {
    const api = await startBackend({ upload: { status: 403, body: '' }, abandon });
    expect(await gen()).toContain('Could not upload the PDF (HTTP 403)');
    expect(process.exitCode).toBe(1);
    const report = await vi.waitUntil(() => api.requests.find(({ path }) => path === '/api/ingest/abandon-upload'));
    expect(JSON.parse(report.body.toString())).toEqual({ project_id: 'p1' });
  });

  it('reports nothing when the upload works', async () => {
    const api = await startBackend();
    await gen();
    expect(api.sent()).not.toContain('POST /api/ingest/abandon-upload');
  });

  it.each([
    ['a text file', 'notes.txt', 'Not a PDF'],
    ['a folder', '.', 'Not a PDF'],
    ['a missing file', 'missing.pdf', 'File not found'],
  ])('rejects %s before any request', async (_name, file, reason) => {
    fs.writeFileSync(path.join(os.homedir(), 'notes.txt'), 'hello');
    const api = await startBackend();
    const output = captureOutput();
    const { genCommand } = await import('../src/commands/gen.js');
    await run(genCommand, path.join(os.homedir(), file));
    expect(output()).toContain(reason);
    expect(process.exitCode).toBe(1);
    expect(api.requests).toEqual([]);
  });

  it('names a command that exists when no vault is set', async () => {
    writeConfig(KEY);
    await startBackend();
    expect(await gen()).toContain('with `brainlattice config`.');
  });

  it('stops before any request without a key', async () => {
    writeConfig({ default_vault: vault() });
    const api = await startBackend();
    expect(await gen()).toContain('No API key is set');
    expect(process.exitCode).toBe(1);
    expect(api.requests).toHaveLength(0);
  });
});
