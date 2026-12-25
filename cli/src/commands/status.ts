import { Command } from "commander";
import chalk from "chalk";
import { getConfig, isSignedIn, type CliConfig } from "../utils/config.js";
import { createApiClient } from "../utils/client.js";
import { providerInfo, readLLMKey, type LLMKey } from "../utils/llmKey.js";
import { reportError, stoppable } from "../utils/terminal.js";
import { createSpinner } from "../utils/spinner.js";

export const statusCommand = new Command("status")
  .description(
    "check the status of your configuration and connection to the backend",
  )
  .option("--json", "print the status as json, without the api key")
  .action(async (options) => {
    const config = getConfig();
    const llm = readLLMKey(config);
    if (!options.json) printLocalConfig(config, llm);

    const spinner = createSpinner({
      text: "connecting to brainlattice backend...",
      isSilent: options.json,
    }).start();
    let backend: BackendStatus;
    try {
      backend = await stoppable(checkBackend);
    } catch (error) {
      spinner.stop();
      return reportError(error);
    }
    if (backend.error) process.exitCode = 1;

    if (options.json) {
      const status = {
        signed_in: isSignedIn(config),
        user_id: config.user_id,
        provider: llm?.provider ?? null,
        default_vault: config.default_vault || null,
        backend,
      };
      console.log(JSON.stringify(status, null, 2));
      return;
    }

    if (backend.error) {
      spinner.fail(`backend check failed: ${backend.error}`);
    } else {
      spinner.succeed(`connected to backend (${backend.latency_ms}ms)`);
      console.log(
        chalk.gray(
          `\nyou have ${chalk.white(backend.project_count)} remote projects available.`,
        ),
      );
      printReadiness(config, llm);
    }
    console.log("");
  });

interface BackendStatus {
  connected: boolean;
  latency_ms?: number;
  project_count?: number;
  error?: string;
}

async function checkBackend(signal: AbortSignal): Promise<BackendStatus> {
  const start = Date.now();
  try {
    const projects = await createApiClient(signal).get("projects/list");
    return { connected: true, latency_ms: Date.now() - start, project_count: projects.length };
  } catch (error: any) {
    if (signal.aborted) throw error;
    return { connected: false, error: error.message };
  }
}

function printLocalConfig(config: CliConfig, llm: LLMKey | null): void {
  console.log(chalk.bold("local configuration:"));
  console.log(`- user_id: ${chalk.cyan(config.user_id || "not set")}`);
  console.log(
    `- session: ${isSignedIn(config) ? chalk.green("logged in") : chalk.yellow("signed out")}`,
  );
  console.log(
    `- api_key: ${llm ? chalk.green(`configured (${providerInfo(llm.provider).label})`) : chalk.red("missing")}`,
  );
  console.log(
    `- default_vault: ${chalk.cyan(config.default_vault || "not set")}`,
  );
  console.log("");
}

function printReadiness(config: CliConfig, llm: LLMKey | null): void {
  if (!llm) {
    console.log(
      chalk.yellow(
        "\nwarning: an api key is required for `gen` and `export`. run `brainlattice config`.",
      ),
    );
  }
  if (!config.default_vault) {
    console.log(
      chalk.yellow(
        "\nwarning: no default vault is set. run `brainlattice config`, or pass --vault to `gen` and `export`.",
      ),
    );
  }
  if (llm && config.default_vault) {
    console.log(
      chalk.green("\n✔ your cli is fully configured and ready to generate!"),
    );
  }
}
