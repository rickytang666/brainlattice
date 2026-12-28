import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { captureOutput, KEY, pressCtrlC, project, run, startApi, useTerminal, writeConfig } from './helpers.js';

const prompts = vi.hoisted(() => ({ choose: vi.fn(), confirm: vi.fn() }));
vi.mock('../src/utils/prompts.js', () => prompts);

const vault = () => path.join(os.homedir(), 'vault');

const exportRoutes = (baseUrl: string, id: string, alreadyRunning: boolean) => ({
  [`POST /api/project/${id}/export/obsidian`]: { body: { success: true, already_running: alreadyRunning } },
  [`GET /api/project/${id}/export/status`]: {
    body: { status: 'complete', progress: 100, message: 'vault assembly complete.' },
  },
  [`GET /api/project/${id}/export/download`]: { body: { download_url: `${baseUrl}/${id}.zip` } },
  [`GET /${id}.zip`]: { body: zipSync({ 'Note.md': strToU8(id) }) },
});

function startBackend(alreadyRunning = false) {
  return startApi((baseUrl) => ({
    'GET /api/projects/list': { body: [project('p1', 'Linear Algebra'), project('p2', 'Physics')] },
    ...exportRoutes(baseUrl, 'p1', alreadyRunning),
    ...exportRoutes(baseUrl, 'p2', alreadyRunning),
  }));
}

async function runExport(...args: string[]) {
  const output = captureOutput();
  const { exportCommand } = await import('../src/commands/export.js');
  await run(exportCommand, ...args);
  return output();
}

beforeEach(() => writeConfig({ ...KEY, default_vault: vault() }));

describe('export', () => {
  it('finds the project by title, ignoring case', async () => {
    await startBackend();
    await runExport('linear algebra');
    expect(fs.readFileSync(path.join(vault(), 'Linear Algebra', 'Note.md'), 'utf-8')).toBe('p1');
    expect(process.exitCode).toBeUndefined();
  });

  it('sends the api key only to start the export', async () => {
    const api = await startBackend();
    await runExport('physics');
    expect(api.sent()).toContain('GET /api/projects/list');
    expect(api.sentWithKey()).toEqual(['POST /api/project/p2/export/obsidian']);
  });

  it('asks which project when the title is unknown', async () => {
    useTerminal(true);
    prompts.choose.mockResolvedValueOnce(project('p2', 'Physics'));
    await startBackend();
    await runExport('chemistry');
    expect(fs.readFileSync(path.join(vault(), 'Physics', 'Note.md'), 'utf-8')).toBe('p2');
  });

  it('finds the project by id', async () => {
    const api = await startBackend();
    await runExport('p2');
    expect(api.sentWithKey()).toEqual(['POST /api/project/p2/export/obsidian']);
  });

  it.each([
    ['an unknown title', ['chemistry'], 'Project "chemistry" not found'],
    ['no title', [], 'Say which project to export'],
  ])('fails instead of asking without a terminal, given %s', async (_name, args, reason) => {
    useTerminal(false);
    const api = await startBackend();
    expect(await runExport(...args)).toContain(reason);
    expect(process.exitCode).toBe(1);
    expect(api.sentWithKey()).toEqual([]);
  });

  it('exports nothing when the picker is cancelled', async () => {
    useTerminal(true);
    prompts.choose.mockImplementationOnce(pressCtrlC);
    const api = await startBackend();
    expect(await runExport()).toContain('Cancelled.');
    expect(process.exitCode).toBe(130);
    expect(api.sentWithKey()).toEqual([]);
  });

  it('leaves no zip in the vault', async () => {
    await startBackend();
    await runExport('physics');
    expect(fs.readdirSync(vault())).toEqual(['Physics']);
  });

  describe('into a folder that already has notes', () => {
    const note = () => path.join(vault(), 'Physics', 'Note.md');

    beforeEach(() => {
      fs.mkdirSync(path.dirname(note()), { recursive: true });
      fs.writeFileSync(note(), 'my edits');
    });

    it.each([
      ['keeps them after a no', async () => false, 'Nothing was changed', undefined],
      ['keeps them after ctrl+c', pressCtrlC, 'Cancelled.', 130],
    ])('%s, before anything is paid for', async (_name, answer, message, exitCode) => {
      useTerminal(true);
      prompts.confirm.mockImplementationOnce(answer);
      const api = await startBackend();
      expect(await runExport('physics')).toContain(message);
      expect(process.exitCode).toBe(exitCode);
      expect(fs.readFileSync(note(), 'utf-8')).toBe('my edits');
      expect(api.sentWithKey()).toEqual([]);
    });

    it('replaces them after a yes', async () => {
      useTerminal(true);
      prompts.confirm.mockResolvedValueOnce(true);
      await startBackend();
      expect(await runExport('physics')).toContain('~/vault/Physics already exists');
      expect(fs.readFileSync(note(), 'utf-8')).toBe('p2');
    });

    it('fails without a terminal to ask in', async () => {
      useTerminal(false);
      const api = await startBackend();
      expect(await runExport('physics')).toContain('pick another vault with --vault');
      expect(process.exitCode).toBe(1);
      expect(fs.readFileSync(note(), 'utf-8')).toBe('my edits');
      expect(api.sentWithKey()).toEqual([]);
    });
  });

  it('does not ask about an empty folder', async () => {
    useTerminal(true);
    prompts.confirm.mockClear();
    fs.mkdirSync(path.join(vault(), 'Physics'), { recursive: true });
    await startBackend();
    await runExport('physics');
    expect(prompts.confirm).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(vault(), 'Physics', 'Note.md'))).toBe(true);
  });

  it('says when it joined an export that was already running', async () => {
    await startBackend(true);
    expect(await runExport('physics')).toContain('already running');
  });

  it('exits 1 when there are no projects', async () => {
    await startApi({ 'GET /api/projects/list': { body: [] } });
    expect(await runExport('physics')).toContain('No projects found');
    expect(process.exitCode).toBe(1);
  });
});
