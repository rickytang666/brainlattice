import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { errorMessage } from './errors.js';

export interface CliConfig {
  llm_provider?: string;
  llm_api_key?: string;
  // written by older versions; `config` drops them once a new key is saved
  gemini_key?: string;
  openai_key?: string;
  openrouter_key?: string;
  default_vault?: string;
  user_id?: string;
  session_token?: string;
  // set at login until the projects made under it have moved to the account
  signed_out_id?: string;
}

const CONFIG_DIR = path.join(os.homedir(), '.brainlattice');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
// it holds the api key and the login token
const OWNER_ONLY = 0o600;

// follows links, even to a file that doesn't exist yet, so saving never replaces a link with a plain file
function resolveLinks(file: string): string {
  try {
    return fs.realpathSync.native(file);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return file;
    const target = fs.readlinkSync(file);
    // joined as text: path.join, path.resolve and the plain realpathSync drop `..` without following links first
    return resolveLinks(path.isAbsolute(target) ? target : `${path.dirname(file)}/${target}`);
  }
}

// getConfig must write through this, not saveConfig: saveConfig reads via getConfig, so they'd recurse
function writeConfig(config: CliConfig): void {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  const file = resolveLinks(CONFIG_FILE);
  // beside the real file, because a rename can't cross disks
  const tempFile = `${file}.${randomUUID()}.tmp`;
  try {
    // no encoding here: with one, Node writes strings on a fast path that skips the flush
    fs.writeFileSync(tempFile, JSON.stringify(config, null, 2), { mode: OWNER_ONLY, flag: 'wx', flush: true });
    fs.renameSync(tempFile, file);
  } catch (error) {
    try {
      fs.rmSync(tempFile, { force: true });
    } catch {
      // the error that stopped the save is the one worth showing
    }
    throw error;
  }
}

// older versions created the file readable by every account on the machine
function restrictExistingConfig(): void {
  try {
    fs.chmodSync(CONFIG_FILE, OWNER_ONLY);
  } catch {
    // a file owned by someone else is still usable, just not ours to restrict
  }
}

// every install gets a user_id, so only the token shows that someone logged in
export const isSignedIn = (config: CliConfig): boolean => Boolean(config.session_token);

function readConfigFile(): CliConfig {
  let content: string;
  try {
    content = fs.readFileSync(CONFIG_FILE, 'utf-8');
  } catch (error) {
    // the settings inside may be fine, so this must not suggest deleting them
    throw new Error(
      `could not open your settings in ~/.brainlattice/config.json. Check the file's permissions.\n${errorMessage(error)}`,
    );
  }
  try {
    const parsed: unknown = JSON.parse(content);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed;
  } catch {
    // the error below covers this too
  }
  // never replaced with a fresh one: it may still hold the only copy of the key, the login and the anonymous id
  throw new Error(
    'your settings in ~/.brainlattice/config.json are damaged, so the file was left as it is. ' +
      'Fix it, or delete it and run `brainlattice config` and `brainlattice login` again.\n' +
      'Deleting it loses access to projects you made while signed out.',
  );
}

export function getConfig(): CliConfig {
  // the backend only accepts a uuid from a signed-out caller
  const generateAnonId = () => randomUUID();

  if (!fs.existsSync(CONFIG_FILE)) {
    const config = { user_id: generateAnonId() };
    writeConfig(config);
    return config;
  }
  restrictExistingConfig();
  const config = readConfigFile();
  // ids from older cli versions looked like anon_x7k2; the backend now rejects them
  if (typeof config.user_id !== 'string' || !config.user_id || config.user_id.startsWith('anon_')) {
    config.user_id = generateAnonId();
    writeConfig(config);
  }
  return config;
}

export function saveConfig(newConfig: Partial<CliConfig>): CliConfig {
  const merged = { ...getConfig(), ...newConfig };
  writeConfig(merged);
  return merged;
}
