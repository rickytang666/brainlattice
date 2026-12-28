import { Command } from 'commander';
import { getConfig, saveConfig } from '../utils/config.js';
import { cleanKey, keyMismatch, PROVIDERS, providerInfo, readLLMKey } from '../utils/llmKey.js';
import { choose, enterKey, enterText } from '../utils/prompts.js';
import { canPrompt, isPromptCancelled, reportCancelled, reportError } from '../utils/terminal.js';
import { closeRail, openRail, warn } from '../utils/ui.js';

export const configCommand = new Command('config')
  .description('Configure your AI provider, API key and default vault')
  .action(async () => {
    if (!canPrompt()) return reportError(new Error('`config` asks questions, so it needs a terminal.'));
    try {
      await runInit();
    } catch (error) {
      if (!isPromptCancelled(error)) return reportError(error);
      reportCancelled('Cancelled, nothing was saved.');
    }
  });

async function runInit() {
  const current = getConfig();
  openRail('Setup');

  const saved = readLLMKey(current);
  const provider = await choose(
    'AI provider',
    PROVIDERS.map(({ id, label }) => ({ label, value: id })),
    saved?.provider,
  );

  const { label, keysUrl } = providerInfo(provider);
  const savedKey = saved?.provider === provider ? saved.apiKey : '';
  const enteredKey = cleanKey(
    await enterKey(`${label} API key`, {
      hint: savedKey ? 'Press enter to keep the saved one' : `Get one at ${keysUrl}`,
      emptyAnswer: savedKey ? 'Kept the saved one' : 'None',
    }),
  );
  const apiKey = enteredKey || savedKey;
  const warning = enteredKey && keyMismatch(provider, enteredKey);
  if (warning) warn(warning);
  if (!apiKey) {
    warn(
      saved
        ? 'No key entered, so your saved provider and key stay as they were.'
        : "`gen` and `export` won't work until you add a key.",
    );
  }

  const defaultVault = await enterText('Default Obsidian vault', {
    example: 'For example ~/obsidian/university',
    current: current.default_vault,
  });

  saveConfig({
    ...(apiKey && {
      llm_provider: provider,
      llm_api_key: apiKey,
      gemini_key: undefined,
      openai_key: undefined,
      openrouter_key: undefined,
    }),
    default_vault: defaultVault,
  });

  closeRail('Saved to ~/.brainlattice/config.json');
}
