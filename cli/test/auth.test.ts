import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import open from 'open';
import ora from 'ora';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  captureOutput,
  configPath,
  damageConfig,
  KEY,
  readConfig,
  run,
  startApi,
  USER_ID,
  writeConfig,
} from './helpers.js';

vi.mock('open', () => ({ default: vi.fn() }));
vi.mock('ora', { spy: true });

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
  it('stops before opening the browser when the settings cannot be read', async () => {
    damageConfig();
    vi.mocked(open).mockClear();
    const { authCommand } = await import('../src/commands/auth.js');
    await expect(run(authCommand)).rejects.toThrow('are damaged');
    expect(open).not.toHaveBeenCalled();
  });

  it('opens an address the web page accepts and saves the token it sends back', async () => {
    const { link, callback, finished } = await startLogin();
    expect(link.origin + link.pathname).toBe('https://web.test/cli-auth');
    expect(callback.origin + callback.pathname).toBe('http://127.0.0.1:4135/callback');

    expect((await reply(callback, { user_id: 'user_1', token: 't' })).status).toBe(200);
    await finished;
    expect(readConfig()).toMatchObject({ user_id: 'user_1', session_token: 't' });
  });

  it('drops connections the browser keeps open, so the command can exit', async () => {
    const { callback, finished } = await startLogin();
    const idle = net.connect(Number(callback.port), callback.hostname);
    onTestFinished(() => void idle.destroy());
    await once(idle, 'connect');
    const closed = once(idle.resume(), 'close');

    expect((await reply(callback, { user_id: 'user_1', token: 't' })).status).toBe(200);
    await finished;
    await closed;
  }, 2000);

  it('ignores a reply it did not ask for, says so and keeps waiting', async () => {
    writeConfig({});
    const { callback, finished, output } = await startLogin();
    const withoutState = new URL(callback);
    withoutState.searchParams.delete('state');

    expect((await reply(withoutState, { user_id: 'user_other', token: 'x' })).status).toBe(400);
    expect((await reply(callback, { state: 'guess', user_id: 'user_other', token: 'x' })).status).toBe(400);
    expect(readConfig()).toEqual({ user_id: USER_ID });
    expect(output()).toContain('Ignored a login from an older tab');

    await reply(callback, { user_id: 'user_1', token: 't' });
    await finished;
    expect(readConfig().user_id).toBe('user_1');
  });

  it.each([
    ['user', { token: 't' }],
    ['token', { user_id: 'user_1' }],
  ])('exits 1 and stays signed out when the reply has no %s', async (_name, params) => {
    writeConfig({});
    const { callback, finished } = await startLogin();
    expect((await reply(callback, params)).status).toBe(400);
    await finished;
    expect(process.exitCode).toBe(1);
    expect(readConfig()).toEqual({ user_id: USER_ID });
  });

  it('fails cleanly when the settings are damaged while the browser is open', async () => {
    writeConfig({});
    const { callback, finished, output } = await startLogin();
    const content = damageConfig();
    expect((await reply(callback, { user_id: 'user_1', token: 't' })).status).toBe(500);
    await finished;
    expect(output()).toContain('are damaged');
    expect(output()).not.toContain('Signed in');
    expect(process.exitCode).toBe(1);
    expect(fs.readFileSync(configPath(), 'utf-8')).toBe(content);
  });

  describe('projects made while signed out', () => {
    const TRANSFER = 'POST /api/project/transfer';

    async function login() {
      const { callback, finished, output } = await startLogin();
      await reply(callback, { user_id: 'user_1', token: 't' });
      await finished;
      return output();
    }

    it('move to the account, without sending the api key', async () => {
      writeConfig(KEY);
      const api = await startApi({ [TRANSFER]: { body: { transferred_count: 2, success: true } } });
      expect(await login()).toContain('Moved 2 projects');
      expect((vi.mocked(ora).mock.lastCall![0] as { suffixText: () => string }).suffixText()).toBe(
        'Moving your projects to your account',
      );
      expect(JSON.parse(api.requests[0].body.toString())).toEqual({ source_id: USER_ID, target_id: 'user_1' });
      expect(api.requests[0].headers.authorization).toBe('Bearer t');
      expect(api.sentWithKey()).toEqual([]);
      expect(readConfig()).toEqual({ ...KEY, user_id: 'user_1', session_token: 't' });
    });

    it('are kept for the next login when moving them fails', async () => {
      writeConfig({});
      const api = await startApi({
        [TRANSFER]: [{ status: 503, body: { detail: 'down' } }, { body: { transferred_count: 1, success: true } }],
      });
      expect(await login()).toContain('Could not move the projects');
      expect(readConfig()).toMatchObject({ user_id: 'user_1', signed_out_id: USER_ID });

      expect(await login()).toContain('Moved 1 project ');
      expect(JSON.parse(api.requests[1].body.toString()).source_id).toBe(USER_ID);
      expect(readConfig().signed_out_id).toBeUndefined();
    });

    it('are not asked about when already signed in', async () => {
      writeConfig({ user_id: 'user_1', session_token: 'old' });
      const api = await startApi({});
      await login();
      expect(api.requests).toEqual([]);
    });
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

  it('exits 1 right away when its local server cannot start', async () => {
    vi.spyOn(net.Server.prototype, 'listen').mockImplementation(function (this: net.Server) {
      const error = Object.assign(new Error('listen EACCES: permission denied 127.0.0.1:4135'), { code: 'EACCES' });
      process.nextTick(() => this.emit('error', error));
      return this;
    });
    vi.mocked(open).mockClear();
    const ctrlCHandlers = process.listeners('SIGINT');
    const output = captureOutput();
    const { authCommand } = await import('../src/commands/auth.js');
    await run(authCommand);
    expect(output()).toContain('Could not run the local server that receives your sign-in: listen EACCES');
    expect(process.exitCode).toBe(1);
    expect(open).not.toHaveBeenCalled();
    expect(process.listeners('SIGINT')).toEqual(ctrlCHandlers);
  }, 2000);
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
    expect(await whoami()).toMatch(/Projects\s+3/);
    expect(api.requests[0].headers.authorization).toBe('Bearer t');
    expect(api.sentWithKey()).toEqual([]);
  });

  it('suggests logging in again when the token expired', async () => {
    await startApi({ 'GET /api/whoami': { status: 401, body: { detail: 'token expired' } } });
    expect(await whoami()).toContain('Try running `brainlattice login` again');
    expect(process.exitCode).toBe(1);
  });
});

it('whoami says so when signed out', async () => {
  writeConfig({});
  const api = await startApi({});
  const output = captureOutput();
  const { whoamiCommand } = await import('../src/commands/auth.js');
  await run(whoamiCommand);
  expect(output()).toContain("You're signed out");
  expect(api.requests).toEqual([]);
});

describe('logout', () => {
  it('drops the token and keeps the api key', async () => {
    writeConfig({ user_id: 'user_1', session_token: 't', llm_api_key: 'k' });
    await logout();
    expect(readConfig()).toEqual({ llm_api_key: 'k' });
  });

  it('keeps the anonymous id that owns signed-out projects', async () => {
    writeConfig({});
    expect(await logout()).toContain('already signed out');
    expect(readConfig()).toEqual({ user_id: USER_ID });
  });

  it('clears an account id an older version saved without a token', async () => {
    writeConfig({ user_id: 'user_1' });
    expect(await logout()).toContain('Signed out');
    expect(readConfig().user_id).toBeUndefined();
  });

  it('goes back to the anonymous id when its projects never moved', async () => {
    writeConfig({ user_id: 'user_1', session_token: 't', signed_out_id: USER_ID });
    await logout();
    expect(readConfig()).toEqual({ user_id: USER_ID });
  });

  async function logout() {
    const output = captureOutput();
    const { logoutCommand } = await import('../src/commands/auth.js');
    await run(logoutCommand);
    return output();
  }
});
