import { Command } from "commander";
import { input, password, select } from "@inquirer/prompts";
import chalk from "chalk";
import { getConfig, saveConfig } from "../utils/config.js";
import { cleanKey, keyMismatch, PROVIDERS, providerInfo, readLLMKey } from "../utils/llmKey.js";
import { canPrompt, isPromptCancelled, reportCancelled, reportError } from "../utils/terminal.js";

export const configCommand = new Command("config")
  .description("configure your ai provider, api key and default vault")
  .action(async () => {
    if (!canPrompt()) return reportError(new Error("`config` asks questions, so it needs a terminal."));
    try {
      await runInit();
    } catch (error) {
      if (!isPromptCancelled(error)) return reportError(error);
      reportCancelled("cancelled, nothing was saved.");
    }
  });

async function runInit() {
  const current = getConfig();

  console.log(chalk.bold.blue("\nbrainlattice cli setup\n"));

  const saved = readLLMKey(current);
  const provider = await select({
    message: "choose your ai provider:",
    choices: PROVIDERS.map(({ id, label }) => ({ name: label, value: id })),
    default: saved?.provider,
  });

  const { label, keysUrl } = providerInfo(provider);
  const savedKey = saved?.provider === provider ? saved.apiKey : "";
  const instruction = savedKey ? "press enter to keep the saved one" : `get one at ${keysUrl}`;
  const enteredKey = cleanKey(
    await password({ message: `enter your ${label} api key (${instruction}):` }),
  );
  const apiKey = enteredKey || savedKey;
  const warning = enteredKey && keyMismatch(provider, enteredKey);
  if (warning) console.log(chalk.yellow(`warning: ${warning}`));
  if (!apiKey) {
    const outcome = saved ? "your saved provider and key stay as they were" : "`gen` and `export` won't work until you add one";
    console.log(chalk.yellow(`no key entered, so ${outcome}.`));
  }

  const defaultVault = await input({
    message:
      "enter your default obsidian vault path (e.g., ~/obsidian/university):",
    default: current.default_vault || "",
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

  console.log(
    chalk.green(
      "\n✔ configuration saved successfully to ~/.brainlattice/config.json\n",
    ),
  );
}
