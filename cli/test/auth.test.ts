import http from 'node:http';
import open from 'open';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { captureOutput, KEY, readConfig, run, startApi, USER_ID, writeConfig } from './helpers.js';

vi.mock('open', () => ({ default: vi.fn() }));

async function startLogin() {
  let reportLink: (url: string) => void;
  const openedLink = new Promise<string>((resolve) => (reportLink = resolve));
  vi.mocked(open).mockImplementation(async (url) => {
    reportLink(url);
    return undefined as never;
  });
  const output = captureOutput();
  const { authCommand } = await import('../src/commands/auth.js');
  const finished = run(authCommand);
  const link = new URL(await openedLink);
  return { link, callback: new URL(link.searchParams.get('redirect_uri')!), finished, output };
}

function reply(callback: URL, params: Record<string, string>): Promise<{ status?: number }> {
  const url = new URL(callback);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  // not fetch: it reuses connections, so a reply could reach the previous test's server on the same port
  return new Promise((resolve, reject) => {
    http.get(url, { agent: false }, (res) => resolve({ status: res.resume().statusCode })).on('error', reject);
  });
}

describe('login', () => {
  it('opens an address the web page accepts and saves the token it sends back', async () => {
    const { link, callback, finished } = await startLogin();
    expect(link.origin + link.pathname).toBe('https://web.test/cli-auth');
    expect(callback.origin + callback.pathname).toBe('http://127.0.0.1:4135/callback');

    expect((await reply(callback, { user_id: 'user_1', token: 't' })).status).toBe(200);
    await finished;
    expect(readConfig()).toMatchObject({ user_id: 'user_1', session_token: 't' });
  });

  it('ignores a reply it did not ask for, says so and keeps waiting', async () => {
    writeConfig({});
    const { callback, finished, output } = await startLogin();
    const withoutState = new URL(callback);
    withoutState.searchParams.delete('state');

    expect((await reply(withoutState, { user_id: 'user_other', token: 'x' })).status).toBe(400);
    expect((await reply(callback, { state: 'guess', user_id: 'user_other', token: 'x' })).status).toBe(400);
    expect(readConfig()).toEqual({ user_id: USER_ID });
    expect(output()).toContain('ignored a login from an older tab');

    await reply(callback, { user_id: 'user_1', token: 't' });
    await finished;
    expect(readConfig().user_id).toBe('user_1');
  });

  it('exits 1 when the reply has no user', async () => {
    const { callback, finished } = await startLogin();
    expect((await reply(callback, {})).status).toBe(400);
    await finished;
    expect(process.exitCode).toBe(1);
  });

  it('exits 1 when another login holds the port', async () => {
    const otherLogin = http.createServer();
    await new Promise<void>((resolve) => otherLogin.listen(4135, '127.0.0.1', resolve));
    onTestFinished(() => void otherLogin.close());
    const output = captureOutput();
    const { authCommand } = await import('../src/commands/auth.js');
    await run(authCommand);
    expect(output()).toContain('already in use');
    expect(process.exitCode).toBe(1);
  });
});

describe('whoami', () => {
  async function whoami() {
    writeConfig({ ...KEY, user_id: 'user_1', session_token: 't' });
    const output = captureOutput();
    const { whoamiCommand } = await import('../src/commands/auth.js');
    await run(whoamiCommand);
    return output();
  }

  it('sends the login token but not the api key', async () => {
    const api = await startApi({ 'GET /api/whoami': { body: { user_id: 'user_1', project_count: 3 } } });
    expect(await whoami()).toMatch(/projects:\s+3/);
    expect(api.requests[0].headers.authorization).toBe('Bearer t');
    expect(api.sentWithKey()).toEqual([]);
  });

  it('suggests logging in again when the token expired', async () => {
    await startApi({ 'GET /api/whoami': { status: 401, body: { detail: 'token expired' } } });
    expect(await whoami()).toContain('try running `brainlattice login` again');
    expect(process.exitCode).toBe(1);
  });
});

describe('logout', () => {
  it('drops the token and keeps the api key', async () => {
    writeConfig({ user_id: 'user_1', session_token: 't', llm_api_key: 'k' });
    captureOutput();
    const { logoutCommand } = await import('../src/commands/auth.js');
    await run(logoutCommand);
    expect(readConfig()).toEqual({ llm_api_key: 'k' });
  });
});
