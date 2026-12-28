import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  captureOutput,
  configPath,
  damageConfig,
  pressCtrlC,
  readConfig,
  run,
  USER_ID,
  useTerminal,
  writeConfig,
} from './helpers.js';

const prompts = vi.hoisted(() => ({ choose: vi.fn(), enterKey: vi.fn(), enterText: vi.fn() }));
vi.mock('../src/utils/prompts.js', () => prompts);

beforeEach(() => useTerminal(true));

const mode = () => fs.statSync(configPath()).mode & 0o777;

async function runConfig(provider: string, key: string, vault = '') {
  prompts.choose.mockResolvedValueOnce(provider);
  prompts.enterKey.mockResolvedValueOnce(key);
  prompts.enterText.mockResolvedValueOnce(vault);
  const output = captureOutput();
  const { configCommand } = await import('../src/commands/config.js');
  await run(configCommand);
  return output();
}

describe('config file permissions', () => {
  it('creates the file readable only by its owner', async () => {
    const { getConfig } = await import('../src/utils/config.js');
    getConfig();
    expect(mode()).toBe(0o600);
  });

  it('tightens a file an older version left readable by everyone', async () => {
    writeConfig({ llm_api_key: 'k' }, 0o644);
    const { getConfig } = await import('../src/utils/config.js');
    expect(getConfig().llm_api_key).toBe('k');
    expect(mode()).toBe(0o600);
  });
});

describe('config', () => {
  it('saves the provider, key and vault, and drops keys from older versions', async () => {
    writeConfig({ gemini_key: 'AIzaOld', openrouter_key: 'sk-or-old' });
    await runConfig('openai', 'sk-proj-new', '~/vault');
    expect(readConfig()).toEqual({
      user_id: USER_ID,
      llm_provider: 'openai',
      llm_api_key: 'sk-proj-new',
      default_vault: '~/vault',
    });
  });

  it('warns about a key from another provider but saves it', async () => {
    expect(await runConfig('anthropic', 'sk-or-x')).toContain('looks like it is from OpenRouter');
    expect(readConfig().llm_api_key).toBe('sk-or-x');
  });

  it('keeps the saved key when the new one is blank', async () => {
    writeConfig({ llm_provider: 'openai', llm_api_key: 'sk-saved' });
    await runConfig('anthropic', '');
    expect(readConfig()).toMatchObject({ llm_provider: 'openai', llm_api_key: 'sk-saved' });
  });

  it('never shows the saved key', async () => {
    writeConfig({ llm_provider: 'openai', llm_api_key: 'sk-saved' });
    const output = await runConfig('openai', '');
    const questions = JSON.stringify([...prompts.enterKey.mock.calls, ...prompts.enterText.mock.calls]);
    expect(output + questions).not.toContain('sk-saved');
    expect(questions).toContain('Press enter to keep the saved one');
    expect(output).not.toContain('No key entered');
    expect(readConfig().llm_api_key).toBe('sk-saved');
  });

  it('fails clearly without a terminal', async () => {
    useTerminal(false);
    const output = captureOutput();
    const { configCommand } = await import('../src/commands/config.js');
    await run(configCommand);
    expect(output()).toContain('needs a terminal');
    expect(process.exitCode).toBe(1);
  });

  it('saves nothing when cancelled partway', async () => {
    writeConfig({ llm_provider: 'openai', llm_api_key: 'sk-saved' });
    prompts.choose.mockResolvedValueOnce('gemini');
    prompts.enterKey.mockResolvedValueOnce('AIzaNew');
    prompts.enterText.mockImplementationOnce(pressCtrlC);
    const output = captureOutput();
    const { configCommand } = await import('../src/commands/config.js');
    await run(configCommand);
    expect(output()).toContain('nothing was saved');
    expect(process.exitCode).toBe(130);
    expect(readConfig()).toMatchObject({ llm_provider: 'openai', llm_api_key: 'sk-saved' });
  });
});

describe('a damaged settings file', () => {
  it.each([
    ['cut off', damageConfig],
    ['empty', () => ''],
    ['not an object', () => 'null'],
  ])('is reported and left as it is when %s', async (_name, makeContent) => {
    const content = makeContent();
    writeConfig({});
    fs.writeFileSync(configPath(), content);
    const { getConfig, saveConfig } = await import('../src/utils/config.js');
    expect(() => getConfig()).toThrow('are damaged');
    expect(() => saveConfig({ default_vault: '/v' })).toThrow('are damaged');
    expect(fs.readFileSync(configPath(), 'utf-8')).toBe(content);
  });

  it('is not blamed when the file cannot be opened', async () => {
    // a folder in its place fails to open even for an account that ignores permissions
    fs.mkdirSync(configPath(), { recursive: true });
    const { getConfig } = await import('../src/utils/config.js');
    expect(() => getConfig()).toThrow(/^could not open your settings(?![\s\S]*delete)/);
  });

  it('stops `config` before it asks anything', async () => {
    const content = damageConfig();
    prompts.choose.mockClear();
    const output = captureOutput();
    const { configCommand } = await import('../src/commands/config.js');
    await run(configCommand);
    expect(output()).toContain('are damaged');
    expect(process.exitCode).toBe(1);
    expect(prompts.choose).not.toHaveBeenCalled();
    expect(fs.readFileSync(configPath(), 'utf-8')).toBe(content);
  });
});

describe('saving settings', () => {
  const saved = { user_id: USER_ID, llm_api_key: 'sk-saved', session_token: 't' };
  const filesBeside = (file: string) => fs.readdirSync(path.dirname(file));

  async function saveVault() {
    const { saveConfig } = await import('../src/utils/config.js');
    saveConfig({ default_vault: '/v' });
  }

  function linkConfigTo(target: string) {
    fs.mkdirSync(path.dirname(configPath()), { recursive: true });
    fs.symlinkSync(target, configPath());
  }

  it('keeps the old settings when the disk fills up partway', async () => {
    writeConfig(saved);
    vi.spyOn(fs, 'writeFileSync').mockImplementation((file) => {
      fs.closeSync(fs.openSync(file as string, 'w'));
      throw new Error('ENOSPC');
    });
    await expect(saveVault()).rejects.toThrow('ENOSPC');
    expect(readConfig()).toEqual(saved);
    expect(filesBeside(configPath())).toEqual(['config.json']);
  });

  it('keeps the old settings when the new file cannot replace them', async () => {
    writeConfig(saved);
    let tempMode: number | undefined;
    vi.spyOn(fs, 'renameSync').mockImplementation((from) => {
      tempMode = fs.statSync(from).mode & 0o777;
      throw new Error('EPERM');
    });
    await expect(saveVault()).rejects.toThrow('EPERM');
    expect(tempMode).toBe(0o600);
    expect(readConfig()).toEqual(saved);
    expect(filesBeside(configPath())).toEqual(['config.json']);
  });

  it('leaves the file readable only by its owner', async () => {
    writeConfig(saved, 0o644);
    await saveVault();
    expect(readConfig()).toEqual({ ...saved, default_vault: '/v' });
    expect(mode()).toBe(0o600);
  });

  it('keeps a linked settings file linked', async () => {
    const target = path.join(os.homedir(), 'dotfiles', 'settings.json');
    fs.mkdirSync(path.dirname(target));
    fs.writeFileSync(target, JSON.stringify(saved));
    linkConfigTo(target);
    const rename = vi.spyOn(fs, 'renameSync');
    await saveVault();
    expect(fs.lstatSync(configPath()).isSymbolicLink()).toBe(true);
    expect(JSON.parse(fs.readFileSync(target, 'utf-8'))).toEqual({ ...saved, default_vault: '/v' });
    // the link's own folder can be on another disk, where the rename would fail
    expect(path.dirname(rename.mock.calls[0][0] as string)).toBe(fs.realpathSync(path.dirname(target)));
    expect(filesBeside(target)).toEqual(['settings.json']);
    expect(filesBeside(configPath())).toEqual(['config.json']);
  });

  it.each([
    ['exists', true],
    ['does not exist yet', false],
  ])('follows a linked folder before `..` when the file %s', async (_name, exists) => {
    const hosts = path.join(os.homedir(), 'hosts');
    fs.mkdirSync(path.join(hosts, 'laptop'), { recursive: true });
    fs.symlinkSync('hosts/laptop', path.join(os.homedir(), 'current'));
    if (exists) fs.writeFileSync(path.join(hosts, 'settings.json'), JSON.stringify(saved));
    // where the link would lead if `current/..` were dropped as text
    fs.writeFileSync(path.join(os.homedir(), 'settings.json'), '{}');
    linkConfigTo('../current/../settings.json');
    await saveVault();
    expect(readConfig().default_vault).toBe('/v');
    expect(filesBeside(path.join(hosts, 'settings.json')).sort()).toEqual(['laptop', 'settings.json']);
  });

  it('creates the file a link points to when it does not exist yet', async () => {
    const dotfiles = path.join(os.homedir(), 'dotfiles');
    fs.mkdirSync(dotfiles);
    // a chain, with a relative second link
    fs.symlinkSync('settings.json', path.join(dotfiles, 'link.json'));
    linkConfigTo(path.join(dotfiles, 'link.json'));
    await saveVault();
    expect(fs.lstatSync(configPath()).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(dotfiles, 'link.json')).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(path.join(dotfiles, 'settings.json')).isFile()).toBe(true);
    expect(readConfig().default_vault).toBe('/v');
  });
});

describe('saved key', () => {
  it.each([
    [
      'new fields',
      { llm_provider: 'gemini', llm_api_key: '\u200bAIzaX\n', openrouter_key: 'r' },
      { provider: 'gemini', apiKey: 'AIzaX' },
    ],
    ['both old keys', { gemini_key: 'g', openrouter_key: 'r' }, { provider: 'openrouter', apiKey: 'r' }],
    ['only an old gemini key', { gemini_key: 'g' }, { provider: 'gemini', apiKey: 'g' }],
    ['only an old openai key', { openai_key: 'o' }, null],
  ])('reads %s', async (_name, config, expected) => {
    const { readLLMKey } = await import('../src/utils/llmKey.js');
    expect(readLLMKey(config)).toEqual(expected);
  });
});
