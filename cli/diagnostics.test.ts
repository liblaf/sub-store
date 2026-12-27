import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { spawnSync } from "bun";
import YAML from "yaml";

const cli = path.join(import.meta.dir, "bin/sub-store.ts");
const secret = "private-test-value";
const id = "0123456789ABCDEFGHJK";
const profile = `${secret}.yaml`;
let directory: string;

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "sub-store-errors-"));
  await fs.mkdir(path.join(directory, "profiles"));
  await fs.writeFile(
    path.join(directory, "config.toml"),
    `[publish]\ntoken="${secret}"\nbase-url="http://127.0.0.1:1"`,
  );
  await fs.writeFile(
    path.join(directory, "proxy-providers.yaml"),
    "proxy-providers: {}",
  );
});

afterEach(async () => {
  await fs.rm(directory, { recursive: true, force: true });
});

function failure(): string {
  const child = spawnSync(
    [process.execPath, cli, "update", "--config", "config.toml"],
    {
      cwd: directory,
      env: {
        ...process.env,
        PATH: directory,
        XDG_CACHE_HOME: directory,
        XDG_CONFIG_HOME: directory,
      },
    },
  );
  const stderr = child.stderr.toString();
  const output = child.stdout.toString() + stderr;
  expect(child.exitCode).toBe(1);
  expect(output).not.toContain(secret);
  expect(output).not.toContain(id);
  expect(output).not.toContain(directory);
  return stderr;
}

test("the URL is visible while editing and omitted from cancellation diagnostics", async () => {
  await fs.writeFile(
    path.join(directory, "proxy-providers.yaml"),
    `proxy-providers:
  Manual: { type: file, path: ./manual.yaml, __sub-store: { id: ${id} } }`,
  );
  await fs.writeFile(
    path.join(directory, "profiles", profile),
    `__sub-store: { id: ${id}, target: stash }`,
  );
  const url = "https://example.test/once";
  const child = spawnSync(
    [process.execPath, cli, "update", "--config", "config.toml"],
    { cwd: directory, stdin: Buffer.from(`${url}\x03`) }, // Ctrl+C before submission
  );
  expect(child.exitCode).toBe(130);
  expect(child.stdout.toString()).toContain(url);
  expect(child.stderr.toString()).not.toContain(url);
});

test.each([
  [
    "a duplicate YAML key",
    `key: ${secret}\nkey: 2`,
    /line 2, column 1.*DUPLICATE_KEY/,
  ],
  ["an unresolved alias", `key: *${secret}`, /YAML alias/],
  [
    "an unknown option",
    `key: !${secret} value\n__sub-store: { id: ${id},target: stash, ${secret}: 1 }`,
    /__sub-store.*unrecognized/,
  ],
  [
    "an unknown rule target",
    `rules: ["MATCH,${secret}"]`,
    /rules\[0\].*unknown proxy or group/,
  ],
  [
    "a duplicate name",
    `proxies: [{name: DIRECT, type: ${secret}}]`,
    /Duplicate.*proxies\[0\]\.name/,
  ],
  [
    "an unknown provider",
    `proxy-groups: [{name: ${secret}, type: select, use: [${secret}]}]`,
    /proxy-groups\[0\]\.use.*undeclared provider/,
  ],
  [
    "a provider name list",
    `proxy-providers: [${secret}]`,
    /proxy-providers.*mapping/,
  ],
  [
    "an invalid native provider mapping",
    `proxy-providers: { ${secret}: { type: file, path: ${secret} } }`,
    /proxy-providers\[0\]\.url/,
  ],
])(
  "update identifies %s without printing private data",
  async (_, input, expected) => {
    const metadata = input.includes("__sub-store:")
      ? ""
      : `\n__sub-store: { id: ${id}, target: stash }`;
    await fs.writeFile(
      path.join(directory, "profiles", profile),
      input + metadata,
    );
    expect(failure()).toMatch(expected);
  },
);

test("registry diagnostics identify positions without echoing keys", async () => {
  await fs.writeFile(
    path.join(directory, "proxy-providers.yaml"),
    YAML.stringify({
      "proxy-providers": {
        [secret]: {
          type: "http",
          url: "https://example.test/",
          path: "./p.yaml",
          "__sub-store": { id },
          headers: { [secret]: 123 },
        },
      },
    }),
  );
  expect(failure()).toMatch(/proxy-providers\[0\]\.headers\[0\]/);
});

test("both validation failures are reported without exposing provider fields", async () => {
  await fs.writeFile(
    path.join(directory, "profiles", profile),
    YAML.stringify({
      "__sub-store": { id, target: "stash" },
      "proxy-groups": [1, 2].map((number) => ({
        name: secret + number,
        type: secret,
        proxies: ["DIRECT"],
      })),
    }),
  );
  const message = failure();
  expect(message).toContain("proxy-groups[0].type");
  expect(message).toContain("proxy-groups[1].type");
});
