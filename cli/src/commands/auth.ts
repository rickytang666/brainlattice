import { Command } from 'commander';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import open from 'open';
import chalk from 'chalk';
import { saveConfig, getConfig, isSignedIn, type CliConfig } from '../utils/config.js';
import { createApiClient } from '../utils/client.js';
import { CANCELLED_EXIT_CODE, isCancelled, reportError, stoppable } from '../utils/terminal.js';
import { createSpinner } from '../utils/spinner.js';

const FRONTEND_URL = process.env.BRAINLATTICE_FRONTEND_URL;
const AUTH_URL = `${FRONTEND_URL}/cli-auth`;

export const authCommand = new Command('login')
  .description('authenticate with your brainlattice account')
  .action(async () => {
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
    const { transferred_count: count } = await createApiClient().post('project/transfer', { source_id: sourceId, target_id: accountId });
    saveConfig({ signed_out_id: undefined });
    if (count > 0) console.log(chalk.green(`✔ moved ${count} project${count === 1 ? '' : 's'} you made while signed out to your account.\n`));
  } catch (err: any) {
    console.error(chalk.yellow(`⚠ could not move the projects you made while signed out: ${err.message}\nthey are safe. run \`brainlattice login\` again to retry.\n`));
  }
}

/** resolves to whether the browser sent back a login, once it is saved */
function waitForBrowserLogin(): Promise<boolean> {
  return new Promise((resolve) => {
    console.log(chalk.bold.blue('\nbrainlattice cli login\n'));

    const server = http.createServer();
    const port = 4135;
    // any web page can call the callback while we wait, so only a reply carrying this value is trusted
    const state = randomUUID();
    const spinner = createSpinner({ text: 'waiting for authentication...' }).start();
    let timeout: NodeJS.Timeout;

    const cleanup = (message?: string, isLoggedIn = false) => {
      spinner.stop();
      if (message) console.log(message);
      clearTimeout(timeout);
      server.close();
      // close() waits for connections the browser keeps open for reuse, which holds up the exit
      server.closeAllConnections();
      resolve(isLoggedIn);
    };

    // handle sigint (ctrl+c)
    const sigintHandler = () => {
      process.exitCode = CANCELLED_EXIT_CODE;
      cleanup(chalk.yellow('\n\n⚠ login cancelled.'));
      process.off('SIGINT', sigintHandler);
    };
    process.on('SIGINT', sigintHandler);

    timeout = setTimeout(() => {
      spinner.warn('login timed out after 5 minutes.');
      process.exitCode = 1;
      cleanup();
      process.off('SIGINT', sigintHandler);
    }, 5 * 60 * 1000);

    server.listen(port, '127.0.0.1', () => {
      const callbackUrl = `http://127.0.0.1:${port}/callback?state=${state}`;
      const fullAuthUrl = `${AUTH_URL}?redirect_uri=${encodeURIComponent(callbackUrl)}`;

      console.log(chalk.gray(`opening browser to ${fullAuthUrl}...`));

      open(fullAuthUrl).catch(() => {
        spinner.warn('could not open browser automatically.');
        console.log(`please open this url manually: ${chalk.cyan(fullAuthUrl)}`);
        spinner.start('waiting for authentication...');
      });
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
        // the web page can't see this rejection and tells the user the login worked
        spinner.warn('ignored a login from an older tab, use the newest one.');
        spinner.start('waiting for authentication...');
        return;
      }

      const userId = url.searchParams.get('user_id');
      const token = url.searchParams.get('token');

      if (!userId || !token) {
        res.writeHead(400, { 'Access-Control-Allow-Origin': '*' });
        res.end('Missing user_id or token');
        console.log(chalk.red('\n✖ authentication failed.'));
        process.exitCode = 1;
        process.off('SIGINT', sigintHandler);
        res.once('close', () => cleanup());
        return;
      }

      saveConfig({
        user_id: userId,
        session_token: token,
        signed_out_id: signedOutId(getConfig())
      });

      res.writeHead(200, { 'Access-Control-Allow-Origin': '*' });
      res.end('OK');

      spinner.succeed(chalk.green('successfully authenticated!'));
      console.log(chalk.gray(`logged in as user: ${userId}\n`));

      process.off('SIGINT', sigintHandler);
      // the browser must get the reply before cleanup drops its connection
      res.once('close', () => cleanup(undefined, true));
    });

    server.on('error', (e: any) => {
      if (e.code === 'EADDRINUSE') {
        spinner.stop();
        console.error(chalk.red(`\n✖ error: port ${port} is already in use. is another login currently running?`));
        process.exitCode = 1;
        process.off('SIGINT', sigintHandler);
        cleanup();
      }
    });
  });
}

export const whoamiCommand = new Command('whoami')
  .description('display the current authenticated user and usage')
  .action(async () => {
    if (!isSignedIn(getConfig())) {
      console.log(chalk.yellow("\n⚠ you're signed out. run `brainlattice login` to sign in.\n"));
      return;
    }

    const spinner = createSpinner({ text: 'fetching user info...' }).start();
    try {
      const user = await stoppable((signal) => createApiClient(signal).get('whoami'));
      spinner.stop();

      console.log(chalk.bold.blue('\nbrainlattice user info\n'));
      console.log(`${chalk.cyan('user id:')}    ${user.user_id}`);
      console.log(`${chalk.cyan('projects:')}   ${user.project_count}`);
      console.log();
    } catch (err: any) {
      spinner.stop();
      if (isCancelled(err)) return reportError(err);
      spinner.fail('failed to fetch user info.');
      console.error(chalk.red(`\n✖ error: ${err.message}\n`));
      process.exitCode = 1;
    }
  });

export const logoutCommand = new Command('logout')
  .description('log out of your brainlattice account')
  .action(async () => {
    const config = getConfig();
    // the anonymous id must survive: it is the only thing that owns projects made while signed out
    if (hasAnonymousId(config)) {
      console.log(chalk.yellow("\n⚠ you're already signed out.\n"));
      return;
    }

    saveConfig({
      user_id: config.signed_out_id,
      session_token: undefined,
      signed_out_id: undefined
    });

    console.log(chalk.green('\n✔ successfully logged out. all local session data cleared.\n'));
  });
