import { Command } from "commander";
import chalk from "chalk";
import ora from "ora";
import { getConfig } from "../utils/config.js";
import { createApiClient } from "../utils/client.js";
import { providerInfo, readLLMKey } from "../utils/llmKey.js";

export const statusCommand = new Command("status")
  .description(
    "check the status of your configuration and connection to the backend",
  )
  .action(async () => {
    const config = getConfig();
    const llm = readLLMKey(config);
    const api = createApiClient();

    // check local config
    console.log(chalk.bold("local configuration:"));
    console.log(`- user_id: ${chalk.cyan(config.user_id || "not set")}`);
    console.log(
      `- session: ${config.session_token ? chalk.green("logged in") : chalk.yellow("anonymous")}`,
    );
    console.log(
      `- api_key: ${llm ? chalk.green(`configured (${providerInfo(llm.provider).label})`) : chalk.red("missing")}`,
    );
    console.log(
      `- default_vault: ${chalk.cyan(config.default_vault || "not set")}`,
    );
    console.log("");

    // check backend connection
    const spinner = ora("connecting to brainlattice backend...").start();
    try {
      const start = Date.now();
      const projects = await api.get("projects/list");
      const latency = Date.now() - start;

      spinner.succeed(`connected to backend (${latency}ms)`);
      console.log(
        chalk.gray(
          `\nyou have ${chalk.white(projects.length)} remote projects available.`,
        ),
      );

      if (!llm) {
        console.log(
          chalk.yellow(
            "\nwarning: an api key is required for `gen` and `export`. run `brainlattice config`.",
          ),
        );
      } else {
        console.log(
          chalk.green(
            "\n✔ your cli is fully configured and ready to generate!",
          ),
        );
      }
    } catch (error: any) {
      spinner.fail(`backend check failed: ${error.message}`);
      process.exitCode = 1;
    }
    console.log("");
  });
