import { Command } from 'commander';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import open from 'open';
import chalk from 'chalk';
import { saveConfig, getConfig, isSignedIn, type CliConfig } from '../utils/config.js';
import { createApiClient } from '../utils/client.js';
import { errorMessage } from '../utils/errors.js';
import type { Account, TransferResult } from '../utils/replies.js';
import { reportCancelled, reportError, stoppable } from '../utils/terminal.js';
import { loading } from '../utils/spinner.js';
import { accent, done, warn } from '../utils/ui.js';

const FRONTEND_URL = process.env.BRAINLATTICE_FRONTEND_URL;
const AUTH_URL = `${FRONTEND_URL}/cli-auth`;

export const authCommand = new Command('login')
  .description('Authenticate with your BrainLattice account')
  .action(async () => {
    // unreadable settings must stop the login here: after the browser step it could no longer be saved
    getConfig();
    if (await waitForBrowserLogin()) await moveSignedOutProjects();
  });

const ANONYMOUS_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const hasAnonymousId = (config: CliConfig): boolean => !isSignedIn(config) && ANONYMOUS_ID.test(config.user_id ?? '');

function signedOutId(config: CliConfig): string | undefined {
  if (config.signed_out_id) return config.signed_out_id;
  return hasAnonymousId(config) ? config.user_id : undefined;
}

async function moveSignedOutProjects(): Promise<void> {
  const { signed_out_id: sourceId, user_id: accountId } = getConfig();
  if (!sourceId) return;
  try {
    const { transferred_count: count } = await loading('Moving your projects to your account', () =>
      createApiClient().post<TransferResult>('project/transfer', { source_id: sourceId, target_id: accountId }),
    );
    saveConfig({ signed_out_id: undefined });
    if (count > 0) done(`Moved ${count} project${count === 1 ? '' : 's'} you made while signed out to your account`);
  } catch (err) {
    warn(
      `Could not move the projects you made while signed out: ${errorMessage(err)}\nThey are safe. Run \`brainlattice login\` again to retry.`,
    );
  }
}

/** resolves to whether the browser sent back a login, once it is saved */
function waitForBrowserLogin(): Promise<boolean> {
  return loading(
    'Waiting for you to sign in',
    () =>
      new Promise((resolve) => {
        const server = http.createServer();
        const port = 4135;
        // any web page can call the callback while we wait, so only a reply carrying this value is trusted
        const state = randomUUID();
        let timeout: NodeJS.Timeout;

        const finish = (isLoggedIn = false) => {
          process.off('SIGINT', onCtrlC);
          clearTimeout(timeout);
          server.close();
          // close() waits for connections the browser keeps open for reuse, which holds up the exit
          server.closeAllConnections();
          resolve(isLoggedIn);
        };

        const onCtrlC = () => {
          reportCancelled('Login cancelled.');
          finish();
        };
        process.on('SIGINT', onCtrlC);

        timeout = setTimeout(
          () => {
            reportError(new Error('login timed out after 5 minutes.'));
            finish();
          },
          5 * 60 * 1000,
        );

        server.listen(port, '127.0.0.1', () => {
          const callbackUrl = `http://127.0.0.1:${port}/callback?state=${state}`;
          const fullAuthUrl = `${AUTH_URL}?redirect_uri=${encodeURIComponent(callbackUrl)}`;

          console.log(`Opening your browser. If nothing opens, go to ${accent(fullAuthUrl)}`);
          open(fullAuthUrl).catch(() => warn('The browser could not be opened, so use the link above.'));
        });

        server.on('request', (req, res) => {
          if (!req.url?.startsWith('/callback')) {
            res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
            res.end();
            return;
          }

          const url = new URL(req.url, `http://127.0.0.1:${port}`);
          if (url.searchParams.get('state') !== state) {
            res.writeHead(400, { 'Access-Control-Allow-Origin': '*' });
            res.end('Unknown login request');
            // keeps waiting, since the newest tab can still finish this login
            warn('Ignored a login from an older tab. Use the newest one.');
            return;
          }

          const userId = url.searchParams.get('user_id');
          const token = url.searchParams.get('token');

          const fail = (status: number, reply: string, error: unknown) => {
            res.writeHead(status, { 'Access-Control-Allow-Origin': '*' });
            res.end(reply);
            reportError(error);
            res.once('close', () => finish());
          };

          if (!userId || !token) {
            const error = new Error(
              'the browser sent back an incomplete login. Run `brainlattice login` to try again.',
            );
            return fail(400, 'Missing user_id or token', error);
          }

          try {
            saveConfig({
              user_id: userId,
              session_token: token,
              signed_out_id: signedOutId(getConfig()),
            });
          } catch (error) {
            // no caller can catch an error thrown in this listener, so it would crash the cli
            return fail(500, 'Could not save the login', error);
          }

          res.writeHead(200, { 'Access-Control-Allow-Origin': '*' });
          res.end('OK');

          done(`Signed in as ${userId}`);
          // the browser must get the reply before finish drops its connection
          res.once('close', () => finish(true));
        });

        server.on('error', (e: NodeJS.ErrnoException) => {
          const problem =
            e.code === 'EADDRINUSE'
              ? `port ${port} is already in use. Is another login running?`
              : `could not run the local server that receives your sign-in: ${e.message}`;
          reportError(new Error(problem));
          finish();
        });
      }),
  );
}

export const whoamiCommand = new Command('whoami')
  .description('Display the current authenticated user and usage')
  .action(async () => {
    if (!isSignedIn(getConfig())) return warn("You're signed out. Run `brainlattice login` to sign in.");

    try {
      const user = await loading('Loading your account', () =>
        stoppable((signal) => createApiClient(signal).get<Account>('whoami')),
      );
      console.log(`${chalk.dim('User ID')}   ${user.user_id}`);
      console.log(`${chalk.dim('Projects')}  ${user.project_count}`);
    } catch (error) {
      reportError(error);
    }
  });

export const logoutCommand = new Command('logout')
  .description('Log out of your BrainLattice account')
  .action(async () => {
    const config = getConfig();
    // the anonymous id must survive: it is the only thing that owns projects made while signed out
    if (hasAnonymousId(config)) return warn("You're already signed out.");

    saveConfig({
      user_id: config.signed_out_id,
      session_token: undefined,
      signed_out_id: undefined,
    });
    done('Signed out');
  });
