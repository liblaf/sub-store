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
});

afterEach(async () => {
  await fs.rm(directory, { recursive: true, force: true });
});

function failure(...args: string[]): string {
  const child = spawnSync([process.execPath, cli, ...args], {
    cwd: directory,
    env: {
      ...process.env,
      PATH: directory,
      XDG_CACHE_HOME: directory,
      XDG_CONFIG_HOME: directory,
    },
  });
  const stderr = child.stderr.toString();
  const output = child.stdout.toString() + stderr;
  expect(child.exitCode).toBe(1);
  expect(output).not.toContain(secret);
  expect(output).not.toContain(id);
  expect(output).not.toContain(directory);
  return stderr;
}

test.each([
  [
    "a duplicate YAML key",
    `key: ${secret}\nkey: 2`,
    /line 2, column 1.*DUPLICATE_KEY/,
  ],
  ["an unresolved alias", `key: *${secret}`, /YAML alias/],
  [
    "an unknown option",
    `key: !${secret} value\n__sub-store: { ${secret}: 1 }`,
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
    /proxy-groups\[0\]\.use\[0\].*unknown provider/,
  ],
])(
  "build identifies %s without printing private data",
  async (_, input, expected) => {
    await fs.writeFile(path.join(directory, profile), input);
    expect(failure("build", "stash", profile)).toMatch(expected);
  },
);

test("profile validation identifies provider and header positions without echoing record keys", async () => {
  await fs.writeFile(
    path.join(directory, profile),
    YAML.stringify({
      "proxy-providers": {
        First: { url: "https://example.invalid" },
        [secret]: {
          url: secret,
          headers: { [secret]: 123 },
          filter: "[" + secret,
        },
      },
    }),
  );
  const message = failure("build", "stash", profile);
  expect(message).toContain("proxy-providers[1].url");
  expect(message).toContain("proxy-providers[1].headers[0]");
  expect(message).toMatch(/proxy-providers\[1\]\.filter.*regular expression/);
});

test("both commands identify multiple invalid generated groups in the same profile", async () => {
  const config = `${secret}.toml`;
  await fs.writeFile(
    path.join(directory, config),
    `[publish]\ntoken = "${secret}"\nbase-url = "http://127.0.0.1:1"\n`,
  );
  await fs.writeFile(
    path.join(directory, "a.yaml"),
    YAML.stringify({
      "__sub-store": { target: "stash", id: "0123456789ABCDEFGHJM" },
    }),
  );
  await fs.writeFile(
    path.join(directory, profile),
    YAML.stringify({
      "__sub-store": { target: "stash", id },
      "proxy-groups": [0, 1].map((n) => ({
        name: secret + n,
        type: secret,
        proxies: ["DIRECT"],
      })),
    }),
  );
  const publish = failure("publish", ".", "--config", config);
  expect(publish).toContain("Profile 2 of 2 (stash)");
  for (const message of [publish, failure("build", "stash", profile)]) {
    expect(message).toMatch(/proxy-groups\[0\]\.type.*generated.*smart/);
    expect(message).toContain("proxy-groups[1].type");
  }
});

test("build distinguishes profile reads, output writes and native validation", async () => {
  expect(failure("build", "stash", profile)).toMatch(/read.*profile.*ENOENT/);
  await fs.writeFile(path.join(directory, profile), "{}");
  expect(failure("build", "stash", profile, "-o", ".")).toMatch(
    /write.*output.*EISDIR/,
  );
  expect(failure("build", "mihomo", profile)).toContain("Install mihomo");
  await fs.writeFile(
    path.join(directory, "mihomo"),
    `#!/bin/sh\necho ${secret} >&2\nexit 42\n`,
    {
      mode: 0o700,
    },
  );
  expect(failure("build", "mihomo-smart", profile)).toMatch(
    /exit 42.*mihomo -t/,
  );
});
