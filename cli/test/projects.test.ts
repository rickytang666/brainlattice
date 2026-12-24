import { confirm } from '@inquirer/prompts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { captureOutput, KEY, project, run, startApi, USER_ID, writeConfig } from './helpers.js';

vi.mock('@inquirer/prompts');

const LIST = 'GET /api/projects/list';

beforeEach(() => writeConfig(KEY));

describe('list', () => {
  async function list() {
    const output = captureOutput();
    const { listCommand } = await import('../src/commands/list.js');
    await run(listCommand);
    return output();
  }

  it('shows each project', async () => {
    const api = await startApi({ [LIST]: { body: [project('p1', 'Physics'), project('p2', 'Math', 'failed')] } });
    const output = await list();
    expect(output).toMatch(/Physics\s+complete/);
    expect(output).toMatch(/Math\s+failed/);
    expect(api.requests[0].headers['x-user-id']).toBe(USER_ID);
    expect(api.sentWithKey()).toEqual([]);
  });

  it('exits 1 with the reason on failure', async () => {
    await startApi({ [LIST]: { status: 503, body: { detail: 'list failed: a dependency is unavailable.' } } });
    expect(await list()).toContain('a dependency is unavailable. (http 503)');
    expect(process.exitCode).toBe(1);
  });
});

describe('status', () => {
  async function status() {
    const output = captureOutput();
    const { statusCommand } = await import('../src/commands/status.js');
    await run(statusCommand);
    return output();
  }

  it('shows the provider but never the key', async () => {
    const api = await startApi({ [LIST]: { body: [project('p1', 'Physics')] } });
    const output = await status();
    expect(api.sent()).toEqual([LIST]);
    expect(api.sentWithKey()).toEqual([]);
    expect(output).toContain('configured (Anthropic)');
    expect(output).toContain('1 remote projects');
    expect(output).not.toContain(KEY.llm_api_key);
  });

  it('exits 1 when the backend is unreachable', async () => {
    vi.stubEnv('BRAINLATTICE_API_URL', 'http://127.0.0.1:1/api');
    expect(await status()).toContain('could not connect to the backend at http://127.0.0.1:1/api/');
    expect(process.exitCode).toBe(1);
  });
});

describe('delete', () => {
  async function remove(identifier: string, isConfirmed = true) {
    vi.mocked(confirm).mockResolvedValue(isConfirmed);
    const api = await startApi({
      [LIST]: { body: [project('p1', 'Physics'), project('p2', 'Notes'), project('p3', 'notes'), { id: 'p4', title: null }] },
      'DELETE /api/project/p1': { body: { success: true } },
      'DELETE /api/project/p3': { body: { success: true } },
      'DELETE /api/project/p4': { body: { success: true } },
    });
    const output = captureOutput();
    const { deleteCommand } = await import('../src/commands/delete.js');
    await run(deleteCommand, identifier);
    return { output: output(), deleted: api.sent().filter((r) => r.startsWith('DELETE')), sentWithKey: api.sentWithKey() };
  }

  it.each([
    ['a title in any case', 'PHYSICS', 'p1'],
    ['an id', 'p3', 'p3'],
  ])('deletes by %s', async (_name, identifier, id) => {
    expect((await remove(identifier)).deleted).toEqual([`DELETE /api/project/${id}`]);
  });

  it('never sends the api key', async () => {
    const { deleted, sentWithKey } = await remove('Physics');
    expect(deleted).toHaveLength(1);
    expect(sentWithKey).toEqual([]);
  });

  it('names an untitled project by its id before deleting it', async () => {
    expect((await remove('p4')).deleted).toEqual(['DELETE /api/project/p4']);
    expect(vi.mocked(confirm).mock.lastCall![0].message).toContain('p4');
  });

  it('lists the ids instead of guessing when several projects share the title', async () => {
    const { output, deleted } = await remove('notes');
    expect(deleted).toEqual([]);
    expect(output).toContain('p2');
    expect(output).toContain('p3');
    expect(process.exitCode).toBe(1);
  });

  it('deletes nothing when declined', async () => {
    expect((await remove('Physics', false)).deleted).toEqual([]);
  });

  it('deletes nothing and exits 1 when nothing matches', async () => {
    expect((await remove('Chemistry')).deleted).toEqual([]);
    expect(process.exitCode).toBe(1);
  });
});
