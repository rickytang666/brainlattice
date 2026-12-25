import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { captureOutput, KEY, run, startApi, writeConfig, type Reply } from './helpers.js';

const pdf = () => path.join(os.homedir(), 'doc.pdf');
const vault = () => path.join(os.homedir(), 'vault');

const extracted = {
  status: 'completed',
  progress: 100,
  metadata: {},
  result: { graph_nodes: 2, graph_preview: { nodes: [{ outbound_links: ['a', 'b'] }, {}] } },
};
const exported = { status: 'complete', progress: 100, message: 'vault assembly complete.' };

function startBackend(replies: { slot?: Reply; upload?: Reply; job?: Reply[]; export?: Reply[] } = {}, onRequest?: (route: string) => void) {
  return startApi((baseUrl) => ({
    'POST /api/ingest/request-upload': replies.slot ?? {
      body: { upload_url: `${baseUrl}/storage/upload`, s3_key: 'key', project_id: 'p1' },
    },
    'PUT /storage/upload': replies.upload ?? { body: '' },
    'POST /api/ingest/finalize-upload': { body: { job_id: 'j1' } },
    'GET /api/ingest/status/j1': replies.job ?? [
      { body: { status: 'processing', progress: 20, metadata: {}, result: null } },
      { body: extracted },
    ],
    'GET /api/project/p1/graph': { body: { nodes: [{ id: 'a' }] } },
    'POST /api/project/p1/export/obsidian': { body: { success: true, already_running: false } },
    'GET /api/project/p1/export/status': replies.export ?? [{ body: { status: 'pending', progress: 0 } }, { body: exported }],
    'GET /api/project/p1/export/download': { body: { download_url: `${baseUrl}/storage/vault.zip` } },
    'GET /storage/vault.zip': { body: zipSync({ 'Note.md': strToU8('hello') }) },
  }), onRequest);
}

async function gen(...args: string[]) {
  const output = captureOutput();
  const { genCommand } = await import('../src/commands/gen.js');
  await run(genCommand, pdf(), ...args);
  return output();
}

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
    expect(output).toMatch(/nodes:\s+2/);
    expect(output).toMatch(/links:\s+2/);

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
    ['a rejected key', { slot: { status: 400, body: { detail: 'anthropic rejected this api key.' } } }, 'anthropic rejected this api key. (http 400)'],
    ['a failed upload', { upload: { status: 403, body: '' } }, 'could not upload the pdf (http 403)'],
    ['a failed extraction', { job: [{ body: { status: 'failed', metadata: {}, result: { error: 'no text in this pdf' } } }] }, 'remote processing failed: no text in this pdf'],
    ['a failed export', { export: [{ body: { status: 'failed', error: 'daily quota reached' } }] }, 'export failed: daily quota reached'],
    ['an html error page', { slot: { status: 502, body: '<html>' } }, 'request failed (http 502)'],
  ])('shows the reason and exits 1 after %s', async (_name, replies, reason) => {
    await startBackend(replies);
    expect(await gen()).toContain(reason);
    expect(process.exitCode).toBe(1);
  });

  it('says when some notes failed', async () => {
    const message = 'vault assembly complete. 1 of 3 notes failed to generate.';
    await startBackend({ export: [{ body: { ...exported, progress: 66, message, failed_notes: 1 } }] });
    expect(await gen()).toContain(message);
    expect(process.exitCode).toBeUndefined();
  });

  it.each([
    ['during extraction', 'GET /api/ingest/status/j1', 'still processing the pdf'],
    ['while notes are written', 'GET /api/project/p1/export/status', 'still writing the notes'],
    ['during the download', 'GET /storage/vault.zip', 'stopped before the vault was saved'],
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
      expect(output).toContain('see the graph on the brainlattice website');
      expect(output).not.toContain('brainlattice export');
    },
  );

  it('starts no processing after ctrl+c during the upload', async () => {
    const api = await startBackend({}, (sent) => sent === 'PUT /storage/upload' && process.emit('SIGINT'));
    expect(await gen()).toContain('nothing is running');
    expect(api.sent()).not.toContain('POST /api/ingest/finalize-upload');
  });

  it.each([
    ['a text file', 'notes.txt', 'not a pdf'],
    ['a folder', '.', 'not a pdf'],
    ['a missing file', 'missing.pdf', 'file not found'],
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
    expect(await gen()).toContain('via `brainlattice config`.');
  });

  it('stops before any request without a key', async () => {
    writeConfig({ default_vault: vault() });
    const api = await startBackend();
    expect(await gen()).toContain('missing api key');
    expect(process.exitCode).toBe(1);
    expect(api.requests).toHaveLength(0);
  });
});
