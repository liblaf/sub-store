import fs from "node:fs/promises";
import path from "node:path";

import { TOML } from "bun";
import { userConfigDir } from "platformdirs";
import { z } from "zod";

import { DiagnosticError, parseSchema, withContext } from "@/lib/diagnostics";
import { publishOrigin } from "@/lib/publish";
import type { PublishOptions } from "@/lib/publish";

const CONFIG_SCHEMA = z.strictObject({
  publish: z.strictObject({
    token: z.string().trim().min(1),
    "base-url": z.string().trim().min(1).optional(),
  }),
});

type ConfigEnvironment = Readonly<Record<string, string | undefined>>;

export function subStoreConfigDir(
  env: ConfigEnvironment = process.env,
): string {
  const xdg = env.XDG_CONFIG_HOME;
  return xdg && path.isAbsolute(xdg)
    ? path.join(xdg, "sub-store")
    : userConfigDir("sub-store");
}

/** Resolve upload settings without exposing configuration values in diagnostics. */
export async function resolvePublishConfig(
  options: { configPath?: string; env?: ConfigEnvironment } = {},
): Promise<PublishOptions> {
  const env = options.env ?? process.env;
  const configPath =
    options.configPath ?? path.join(subStoreConfigDir(env), "config.toml");
  const text = await withContext(
    "Failed to read configuration file. Check --config or config.toml.",
    () => fs.readFile(configPath, "utf8"),
  );

  let parsed: unknown;
  try {
    parsed = TOML.parse(text);
  } catch {
    throw new DiagnosticError(
      "Invalid TOML configuration. Check the syntax of the selected config file.",
    );
  }
  const config = parseSchema(CONFIG_SCHEMA, parsed, "the TOML configuration");
  const url = config.publish["base-url"] ?? "https://subs.liblaf.me";
  publishOrigin(url);
  return {
    token: config.publish.token,
    url,
  };
}
