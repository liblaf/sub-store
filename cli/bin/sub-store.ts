#!/usr/bin/env bun
import path from "node:path";

import { program } from "@commander-js/extra-typings";
import confirm from "@inquirer/confirm";
import input from "@inquirer/input";

import { resolvePublishConfig, subStoreConfigDir } from "@/cli/config";
import { describeError } from "@/lib/diagnostics";
import { update } from "@/lib/publish/update";
import { description, version } from "@/package.json";

program.name("sub-store").description(description).version(version);
program
  .command("update")
  .description("Update providers and publish native Mihomo and Stash profiles")
  .option(
    "--config <path>",
    "config.toml next to proxy-providers.yaml and profiles/",
  )
  .action(async (options) => {
    try {
      const configPath = path.resolve(
        options.config ?? path.join(subStoreConfigDir(), "config.toml"),
      );
      const settings = await resolvePublishConfig({ configPath });
      const result = await update(path.dirname(configPath), settings, {
        askUrl: () =>
          input(
            { message: "Ephemeral URL (Enter to skip)" },
            { clearPromptOnDone: true },
          ),
        retryUpload: () =>
          confirm({
            message: "Retry saved upload without downloading again?",
            default: true,
          }),
        log: (message) => console.log(message),
        warn: (message) => console.warn(`Warning: ${message}`),
      });
      console.log(
        `Updated ${result.updated} · Skipped ${result.skipped} · Failed ${result.failed} · Published ${result.published} profiles`,
      );
      if (result.failed) process.exitCode = 1;
    } catch (error) {
      if (error instanceof Error && error.name === "ExitPromptError") {
        console.warn("Update cancelled.");
        process.exitCode = 130;
        return;
      }
      program.error(`Update failed. ${describeError(error)}`);
    }
  });
await program.parseAsync();
