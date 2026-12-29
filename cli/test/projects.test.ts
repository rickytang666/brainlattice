import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  captureOutput,
  KEY,
  pressCtrlC,
  project,
  run,
  startApi,
  USER_ID,
  useTerminal,
  writeConfig,
} from './helpers.js';

const prompts = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock('../src/utils/prompts.js', () => prompts);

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
    ['with none', [], "You're signed out"],
  ])('says so when signed out %s', async (_name, projects, message) => {
    await startApi({ [LIST]: { body: projects } });
    expect(await list()).toContain(message);
  });

  it('says nothing about signing in when signed in', async () => {
    writeConfig({ session_token: 't' });
    await startApi({ [LIST]: { body: [] } });
    expect(await list()).not.toContain('signed out');
  });

  it('says under a project how many of its parts failed, without moving the table', async () => {
    const body = [project('p1', 'Physics'), project('p2', 'Math')];
    await startApi({ [LIST]: [{ body }, { body: [{ ...body[0], failed_parts: 2, total_parts: 14 }, body[1]] }] });
    const [header, physics, math] = (await list()).split('\n');
    expect(await list()).toContain(
      [header, physics, "          2 of 14 parts couldn't be read. Upload the PDF again to retry.", math].join('\n'),
    );
  });

  it.each([
    ['every part worked', { failed_parts: 0, total_parts: 14 }],
    ['the counts are unknown', { failed_parts: null, total_parts: null }],
    ['the server is older', {}],
  ])('says nothing about parts when %s', async (_name, counts) => {
    await startApi({ [LIST]: { body: [{ ...project('p1', 'Physics'), ...counts }] } });
    const output = await list();
    expect(output).toContain('Physics');
    expect(output).not.toMatch(/parts|null|undefined/);
  });

  it.each([
    ['with counts', { failed_parts: 2, total_parts: 14 }, { failed_parts: 2, total_parts: 14 }],
    ['from an older server', {}, { failed_parts: null, total_parts: null }],
  ])('prints only json with --json, %s', async (_name, sent, printed) => {
    await startApi({ [LIST]: { body: [{ ...project(USER_ID, 'Physics'), progress: 5, ...sent }] } });
    expect(JSON.parse(await list('--json'))).toEqual([{ ...project(USER_ID, 'Physics'), ...printed }]);
  });

  it('exits 1 with the reason on failure', async () => {
    await startApi({ [LIST]: { status: 503, body: { detail: 'list failed: a dependency is unavailable.' } } });
    expect(await list()).toContain('a dependency is unavailable. (HTTP 503)');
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
    expect(output).toContain('set, for Anthropic');
    expect(output).toMatch(/Projects\s+1/);
    expect(output).not.toContain(KEY.llm_api_key);
  });

  it('says when there is no default vault', async () => {
    await startApi({ [LIST]: { body: [] } });
    const withoutVault = await status();
    expect(withoutVault).toContain('There is no default vault');

    writeConfig({ ...KEY, default_vault: '~/vault' });
    expect(await status()).not.toContain('There is no default vault');
  });

  it('prints only json with --json, without the key', async () => {
    await startApi({ [LIST]: { body: [project('p1', 'Physics')] } });
    const output = await status('--json');
    expect(JSON.parse(output)).toMatchObject({
      signed_in: false,
      provider: 'anthropic',
      default_vault: null,
      backend: { connected: true, project_count: 1 },
    });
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
    prompts.confirm.mockImplementation(answer);
    const api = await startApi({
      [LIST]: {
        body: [project('p1', 'Physics'), project('p2', 'Notes'), project('p3', 'notes'), { id: 'p4', title: null }],
      },
      'DELETE /api/project/p1': { body: { success: true } },
      'DELETE /api/project/p3': { body: { success: true } },
      'DELETE /api/project/p4': { body: { success: true } },
    });
    const output = captureOutput();
    const { deleteCommand } = await import('../src/commands/delete.js');
    await run(deleteCommand, identifier, ...flags);
    return {
      output: output(),
      deleted: api.sent().filter((r) => r.startsWith('DELETE')),
      sentWithKey: api.sentWithKey(),
    };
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
    expect(prompts.confirm.mock.lastCall![0]).toContain('p4');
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
    const { deleted } = await remove('Physics', pressCtrlC);
    expect(deleted).toEqual([]);
    expect(process.exitCode).toBe(130);
  });

  it('survives ctrl+c while searching, and deletes nothing', async () => {
    const api = await startApi({ [LIST]: { body: [project('p1', 'Physics')] } }, () => process.emit('SIGINT'));
    const output = captureOutput();
    const { deleteCommand } = await import('../src/commands/delete.js');
    await run(deleteCommand, 'Physics', '--yes');
    expect(output()).toContain('Cancelled.');
    expect(process.exitCode).toBe(130);
    expect(api.sent()).toEqual([LIST]);
  });

  it('needs --yes without a terminal', async () => {
    useTerminal(false);
    const { deleted, output } = await remove('Physics');
    expect(deleted).toEqual([]);
    expect(output).toContain('Pass --yes');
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
