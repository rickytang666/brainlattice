import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { select } from '@inquirer/prompts';
import { strToU8, zipSync } from 'fflate';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelled, captureOutput, KEY, project, run, startApi, useTerminal, writeConfig } from './helpers.js';

vi.mock('@inquirer/prompts');

const vault = () => path.join(os.homedir(), 'vault');

const exportRoutes = (baseUrl: string, id: string, alreadyRunning: boolean) => ({
  [`POST /api/project/${id}/export/obsidian`]: { body: { success: true, already_running: alreadyRunning } },
  [`GET /api/project/${id}/export/status`]: { body: { status: 'complete', progress: 100, message: 'vault assembly complete.' } },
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
    expect(fs.readFileSync(path.join(vault(), 'linear_algebra', 'Note.md'), 'utf-8')).toBe('p1');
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
    vi.mocked(select).mockResolvedValueOnce(project('p2', 'Physics'));
    await startBackend();
    await runExport('chemistry');
    expect(fs.readFileSync(path.join(vault(), 'physics', 'Note.md'), 'utf-8')).toBe('p2');
  });

  it('finds the project by id', async () => {
    const api = await startBackend();
    await runExport('p2');
    expect(api.sentWithKey()).toEqual(['POST /api/project/p2/export/obsidian']);
  });

  it.each([
    ['an unknown title', ['chemistry'], 'project "chemistry" not found'],
    ['no title', [], 'say which project to export'],
  ])('fails instead of asking without a terminal, given %s', async (_name, args, reason) => {
    useTerminal(false);
    const api = await startBackend();
    expect(await runExport(...args)).toContain(reason);
    expect(process.exitCode).toBe(1);
    expect(api.sentWithKey()).toEqual([]);
  });

  it('exports nothing when the picker is cancelled', async () => {
    useTerminal(true);
    vi.mocked(select).mockRejectedValueOnce(cancelled());
    const api = await startBackend();
    expect(await runExport()).toContain('cancelled.');
    expect(process.exitCode).toBe(130);
    expect(api.sentWithKey()).toEqual([]);
  });

  it('leaves no zip in the vault', async () => {
    await startBackend();
    await runExport('physics');
    expect(fs.readdirSync(vault())).toEqual(['physics']);
  });

  it('says when it joined an export that was already running', async () => {
    await startBackend(true);
    expect(await runExport('physics')).toContain('already running');
  });

  it('exits 1 when there are no projects', async () => {
    await startApi({ 'GET /api/projects/list': { body: [] } });
    expect(await runExport('physics')).toContain('no projects found');
    expect(process.exitCode).toBe(1);
  });
});
