import { writeFileSync } from "node:fs";
import { defineConfig, mergeConfig, type Plugin } from "vite";
import baseConfig from "./vite.config";

const { DEV_USER_ID, DEV_READY_FILE } = process.env;

const localDev: Plugin = {
  name: "local-dev",
  configureServer(server) {
    // tells scripts/dev.sh that this process got the port, not another one already answering on it
    server.httpServer?.once("listening", () => {
      if (DEV_READY_FILE) writeFileSync(DEV_READY_FILE, "");
    });
  },
  // the key src/config.ts keeps the signed-out ID under, so the page opens with the sample projects
  transformIndexHtml: () => [
    {
      tag: "script",
      children: `localStorage.setItem("brainlattice_session_id", ${JSON.stringify(DEV_USER_ID)});`,
      injectTo: "head-prepend",
    },
  ],
};

// used only by scripts/dev.sh
export default mergeConfig(
  baseConfig,
  defineConfig({
    // no .env file is read, since frontend/.env can hold a live API address and Clerk key
    envDir: false,
    plugins: [localDev],
    server: { host: "127.0.0.1", port: 5300, strictPort: true },
  }),
);
