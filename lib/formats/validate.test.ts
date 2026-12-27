import { describe, expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { which } from "bun";
import YAML from "yaml";

import { PROFILE_SCHEMA } from "@/lib/core/profile";
import { renderProfile } from "@/lib/core/template";

import { MIHOMO_CONFIG_SCHEMA } from "./mihomo/schema";
import { validateWithMihomo } from "./validate";

const nativeMihomo = which("mihomo");

async function withFakeMihomo(
  script: string,
  check: (directory: string) => Promise<void>,
) {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "sub-store-validator-test-"),
  );
  const previousPath = process.env.PATH;
  try {
    await fs.writeFile(
      path.join(directory, "mihomo"),
      `#!/bin/sh\n${script}\n`,
      { mode: 0o700 },
    );
    process.env.PATH = `${directory}:${previousPath ?? ""}`;
    await check(directory);
  } finally {
    process.env.PATH = previousPath;
    await fs.rm(directory, { recursive: true, force: true });
  }
}

describe("native Mihomo validation", () => {
  test("withholds sensitive diagnostics and removes the private temporary configuration", async () => {
    await withFakeMihomo(
      'printf "%s\\n" "$4" > "$(dirname "$0")/config-path"\nstat -c %a "$4" > "$(dirname "$0")/mode"\nprintf "credential-from-config" >&2\nexit 1',
      async (directory) => {
        let failure: unknown;
        try {
          await validateWithMihomo("password: credential-from-config\n");
        } catch (error) {
          failure = error;
        }
        expect(failure).toBeInstanceOf(Error);
        expect(String(failure)).toContain("mihomo -t locally");
        expect(String(failure)).not.toContain("credential-from-config");
        expect((failure as Error).cause).toBeUndefined();
        expect(
          (await fs.readFile(path.join(directory, "mode"), "utf8")).trim(),
        ).toBe("600");
        const config = (
          await fs.readFile(path.join(directory, "config-path"), "utf8")
        ).trim();
        expect(await fs.exists(path.dirname(config))).toBe(false);
      },
    );
  });

  test("bounds excessive native output and cleans up after terminating the validator", async () => {
    await withFakeMihomo(
      'printf "%s\\n" "$4" > "$(dirname "$0")/config-path"\nexec yes credential-from-config',
      async (directory) => {
        await expect(validateWithMihomo("{}\n")).rejects.toThrow("1 MiB limit");
        const config = (
          await fs.readFile(path.join(directory, "config-path"), "utf8")
        ).trim();
        expect(await fs.exists(path.dirname(config))).toBe(false);
      },
    );
  });

  test("requires mihomo on PATH even when mihomo-smart is available", async () => {
    await withFakeMihomo("exit 0", async (directory) => {
      await fs.rename(
        path.join(directory, "mihomo"),
        path.join(directory, "mihomo-smart"),
      );
      process.env.PATH = directory;
      await expect(validateWithMihomo("{}\n")).rejects.toThrow(
        "Install mihomo and make it available on PATH.",
      );
    });
  });

  test.skipIf(!nativeMihomo)(
    "accepts an offline profile with YAML anchors and native settings",
    async () => {
      const providerId = "0123456789ABCDEFGHJM";
      const raw = `
__sub-store: {id: "0123456789ABCDEFGHJK",target: mihomo}
mixed-port: 17890
mode: rule
ipv6: false
dns:
  enable: false
proxies:
  - name: Local
    type: direct
proxy-providers:
  Example:
    type: http
    url: https://example.test/proxy-providers/${providerId}/mihomo.yaml
    path: ./proxy-providers/Example.yaml
    interval: 86400
    proxy: DIRECT
__anchors:
  selection: &selection
    type: select
    icon: https://example.invalid/icon.png
proxy-groups:
  - <<: *selection
    name: PROXY
    proxies: [Local]
  - <<: *selection
    name: Backup
    proxies: [Local]
  - name: Dynamic
    type: select
    include-all-providers: true
    empty-fallback: REJECT
rules:
  - MATCH,PROXY
`;
      const profile = PROFILE_SCHEMA.parse(YAML.parse(raw, { merge: true }));
      const body = renderProfile(
        profile,
        {
          Example: {
            type: "file",
            path: "./proxy-providers/Example.yaml",
            "__sub-store": { id: providerId },
          },
        },
        new URL("https://example.test"),
      );
      const config = MIHOMO_CONFIG_SCHEMA.parse(YAML.parse(body));
      expect(config["mixed-port"]).toBe(17890);
      expect(config.dns).toEqual({ enable: false });
      expect(config["proxy-groups"]?.[1]).toEqual({
        name: "Backup",
        type: "select",
        proxies: ["Local"],
        icon: "https://example.invalid/icon.png",
      });
      expect(config["proxy-groups"]?.[2]).toEqual({
        name: "Dynamic",
        type: "select",
        "include-all-providers": true,
        "empty-fallback": "REJECT",
      });
      expect(config).not.toHaveProperty("__sub-store");
      expect(config).not.toHaveProperty("__anchors");
      await validateWithMihomo(raw);
      await validateWithMihomo(body);
    },
  );
});
