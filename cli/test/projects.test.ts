import { confirm } from '@inquirer/prompts';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelled, captureOutput, KEY, project, run, startApi, USER_ID, useTerminal, writeConfig } from './helpers.js';

vi.mock('@inquirer/prompts');

const LIST = 'GET /api/projects/list';

beforeEach(() => writeConfig(KEY));

describe('list', () => {
  async function list(...args: string[]) {
    const output = captureOutput();
    const { listCommand } = await import('../src/commands/list.js');
    await run(listCommand, ...args);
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

  it('shows the start of each id, which is what export and delete accept', async () => {
    await startApi({ [LIST]: { body: [project(USER_ID, 'Physics')] } });
    const output = await list();
    expect(output).toContain('3f2b8c1e  Physics');
    expect(output).not.toContain(USER_ID);
  });

  it.each([
    ['with projects', [project('p1', 'Physics')], 'only this computer can see these'],
    ['with none', [], "you're signed out"],
  ])('says so when signed out %s', async (_name, projects, message) => {
    await startApi({ [LIST]: { body: projects } });
    expect(await list()).toContain(message);
  });

  it('says nothing about signing in when signed in', async () => {
    writeConfig({ session_token: 't' });
    await startApi({ [LIST]: { body: [] } });
    expect(await list()).not.toContain('signed out');
  });

  it('prints only json with --json', async () => {
    await startApi({ [LIST]: { body: [{ ...project(USER_ID, 'Physics'), progress: 5 }] } });
    expect(JSON.parse(await list('--json'))).toEqual([project(USER_ID, 'Physics')]);
  });

  it('exits 1 with the reason on failure', async () => {
    await startApi({ [LIST]: { status: 503, body: { detail: 'list failed: a dependency is unavailable.' } } });
    expect(await list()).toContain('a dependency is unavailable. (http 503)');
    expect(process.exitCode).toBe(1);
  });
});

describe('status', () => {
  async function status(...args: string[]) {
    const output = captureOutput();
    const { statusCommand } = await import('../src/commands/status.js');
    await run(statusCommand, ...args);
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

  it('is only ready once a vault is set too', async () => {
    await startApi({ [LIST]: { body: [] } });
    const withoutVault = await status();
    expect(withoutVault).toContain('no default vault is set');
    expect(withoutVault).not.toContain('fully configured');

    writeConfig({ ...KEY, default_vault: '~/vault' });
    expect(await status()).toContain('fully configured');
  });

  it('prints only json with --json, without the key', async () => {
    await startApi({ [LIST]: { body: [project('p1', 'Physics')] } });
    const output = await status('--json');
    expect(JSON.parse(output)).toMatchObject({ signed_in: false, provider: 'anthropic', default_vault: null, backend: { connected: true, project_count: 1 } });
    expect(output).not.toContain(KEY.llm_api_key);
  });

  it('exits 1 when the backend is unreachable', async () => {
    vi.stubEnv('BRAINLATTICE_API_URL', 'http://127.0.0.1:1/api');
    expect(await status()).toContain('could not connect to the backend at http://127.0.0.1:1/api/');
    expect(process.exitCode).toBe(1);
  });
});

describe('delete', () => {
  beforeEach(() => useTerminal(true));

  async function remove(identifier: string, answer: () => Promise<boolean> = async () => true, ...flags: string[]) {
    vi.mocked(confirm).mockImplementation(answer as never);
    const api = await startApi({
      [LIST]: { body: [project('p1', 'Physics'), project('p2', 'Notes'), project('p3', 'notes'), { id: 'p4', title: null }] },
      'DELETE /api/project/p1': { body: { success: true } },
      'DELETE /api/project/p3': { body: { success: true } },
      'DELETE /api/project/p4': { body: { success: true } },
    });
    const output = captureOutput();
    const { deleteCommand } = await import('../src/commands/delete.js');
    await run(deleteCommand, identifier, ...flags);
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
    expect((await remove('Physics', async () => false)).deleted).toEqual([]);
  });

  it('deletes nothing when cancelled', async () => {
    const { deleted } = await remove('Physics', () => Promise.reject(cancelled()));
    expect(deleted).toEqual([]);
    expect(process.exitCode).toBe(130);
  });

  it('survives ctrl+c while searching, and deletes nothing', async () => {
    const api = await startApi({ [LIST]: { body: [project('p1', 'Physics')] } }, () => process.emit('SIGINT'));
    const output = captureOutput();
    const { deleteCommand } = await import('../src/commands/delete.js');
    await run(deleteCommand, 'Physics', '--yes');
    expect(output()).toContain('cancelled.');
    expect(process.exitCode).toBe(130);
    expect(api.sent()).toEqual([LIST]);
  });

  it('needs --yes without a terminal', async () => {
    useTerminal(false);
    const { deleted, output } = await remove('Physics');
    expect(deleted).toEqual([]);
    expect(output).toContain('pass --yes');
    expect(process.exitCode).toBe(1);
  });

  it('does not ask with --yes', async () => {
    useTerminal(false);
    expect((await remove('Physics', async () => false, '--yes')).deleted).toEqual(['DELETE /api/project/p1']);
  });

  it('deletes nothing and exits 1 when nothing matches', async () => {
    expect((await remove('Chemistry')).deleted).toEqual([]);
    expect(process.exitCode).toBe(1);
  });
});

describe('findProjects', () => {
  const [first, second] = [project('aaaaaaaa-1', 'aaaaaaaa'), project('aaaaaaaa-2', 'Notes')];

  it.each([
    ['a full id over a title', 'aaaaaaaa-2', [second]],
    ['a title over the start of an id', 'AAAAAAAA', [first]],
    ['the start of an id', 'aaaaaaaa-', [first, second]],
    ['nothing for a shorter start', 'aaaa', []],
  ])('matches %s', async (_name, identifier, expected) => {
    const { findProjects } = await import('../src/utils/projects.js');
    expect(findProjects([first, second], identifier)).toEqual(expected);
  });
});
