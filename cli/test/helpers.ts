import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Command } from 'commander';
import { onTestFinished, vi } from 'vitest';
import type { Project } from '../src/utils/replies.js';

export const USER_ID = '3f2b8c1e-1111-4222-8333-444455556666';
export const KEY = { llm_provider: 'anthropic', llm_api_key: 'sk-ant-test' };

export const configPath = () => path.join(os.homedir(), '.brainlattice', 'config.json');
export const readConfig = () => JSON.parse(fs.readFileSync(configPath(), 'utf-8'));

export function writeConfig(config: object, mode = 0o600): void {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify({ user_id: USER_ID, ...config }));
  fs.chmodSync(configPath(), mode);
}

/** a settings file cut off partway through, with the key and login still in it */
export function damageConfig(): string {
  writeConfig({ ...KEY, session_token: 't' });
  const cutOff = fs.readFileSync(configPath(), 'utf-8').slice(0, -2);
  fs.writeFileSync(configPath(), cutOff);
  return cutOff;
}

interface SentRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

export interface Reply {
  status?: number;
  body: unknown;
}

// an array is served in order, and its last entry repeats
type Routes = Record<string, Reply | Reply[]>;

export async function startApi(routes: Routes | ((baseUrl: string) => Routes), onRequest?: (route: string) => void) {
  const requests: SentRequest[] = [];
  let table: Routes = {};
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const route = `${req.method} ${req.url}`;
    requests.push({ method: req.method!, path: req.url!, headers: req.headers, body: Buffer.concat(chunks) });

    onRequest?.(route);
    const entry = table[route];
    const reply = Array.isArray(entry) ? (entry.length > 1 ? entry.shift()! : entry[0]) : entry;
    const { status = 200, body } = reply ?? { status: 404, body: { detail: `no fake reply for ${route}` } };
    res.writeHead(status);
    res.end(body instanceof Uint8Array || typeof body === 'string' ? body : JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });

  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  table = typeof routes === 'function' ? routes(baseUrl) : routes;
  vi.stubEnv('BRAINLATTICE_API_URL', `${baseUrl}/api`);
  const names = (sent: SentRequest[]) => sent.map((r) => `${r.method} ${r.path}`);
  return {
    requests,
    sent: () => names(requests),
    sentWithKey: () => names(requests.filter(({ headers }) => headers['x-llm-provider'] || headers['x-llm-api-key'])),
  };
}

export function captureOutput() {
  const lines: string[] = [];
  const record = (...args: unknown[]) => void lines.push(args.join(' '));
  vi.spyOn(console, 'log').mockImplementation(record);
  vi.spyOn(console, 'error').mockImplementation(record);
  vi.spyOn(process.stderr, 'write').mockImplementation((text) => {
    lines.push(String(text));
    return true;
  });
  return () => lines.join('\n').replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
}

export async function run(command: Command, ...args: string[]): Promise<void> {
  await command.parseAsync(args, { from: 'user' });
}

/** the commands only ask questions when both ends are a terminal */
export function useTerminal(isTerminal: boolean): void {
  for (const stream of [process.stdin, process.stdout]) {
    const original = Object.getOwnPropertyDescriptor(stream, 'isTTY');
    Object.defineProperty(stream, 'isTTY', { value: isTerminal, configurable: true });
    onTestFinished(() => {
      if (original) Object.defineProperty(stream, 'isTTY', original);
      else delete (stream as { isTTY?: boolean }).isTTY;
    });
  }
}

/** answers a mocked prompt with ctrl+c */
export async function pressCtrlC(): Promise<never> {
  // imported late: the modules reload before each test, and the commands check for their own copy of this class
  const { PromptCancelled } = await import('../src/utils/terminal.js');
  throw new PromptCancelled();
}

export const project = (id: string, title: string, status: Project['status'] = 'complete'): Project => ({
  id,
  title,
  status,
  created_at: '2026-12-01T00:00:00Z',
});
