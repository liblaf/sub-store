import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import YAML from "yaml";

import { MAX_UPLOAD_BYTES } from "@/lib/core/snapshot";
import { createEnv } from "@/tests/worker/test-env";
import app from "@/worker";

import { publishOrigin, upload } from "./index";
import { readLocal } from "./local";
import { update } from "./update";

let root: string;
const settings = { url: "https://worker.test", token: "test-admin" };
const fixedId = "0123456789ABCDEFGHJK";
const fileId = "0123456789ABCDEFGHJM";
const profileId = "0123456789ABCDEFGHJN";
const temporary = "https://127.0.0.1:1111/secret-once";
const webPage = "https://Portal.example.test:443";
const userinfo = "total=6;  upload=01; download=2; vendor=bonus";
const providers = {
  Fixed: {
    type: "http",
    url: "https://example.test/fixed",
    path: "./proxy-providers/fixed.yaml",
    "__sub-store": { id: fixedId },
  },
  File: {
    type: "file",
    path: "./proxy-providers/file.yaml",
    "__sub-store": { id: fileId },
    override: { "additional-prefix": "[File] " },
  },
};
const nativeProviders = {
  Fixed: {
    url: `${settings.url}/proxy-providers/${fixedId}/mihomo.yaml`,
    path: providers.Fixed.path,
    interval: 86400,
  },
  File: {
    url: `${settings.url}/proxy-providers/${fileId}/mihomo.yaml`,
    path: providers.File.path,
    interval: 86400,
  },
};
const profile = {
  "__sub-store": { id: profileId, target: "stash" },
  "proxy-providers": nativeProviders,
  "proxy-groups": [{ name: "Auto", type: "smart", use: ["Fixed", "File"] }],
  rules: ["MATCH,Auto"],
};
const body = `#SUBSCRIBED ${temporary}\nproxies: [{name: Node, type: direct}]\nrules: ['MATCH,REJECT']\n`;
function subscription() {
  return new Response(body, {
    headers: {
      "Profile-Web-Page-Url": webPage,
      "Subscription-Userinfo": userinfo,
      "Set-Cookie": "private-upstream-cookie",
      Date: "Wed, 01 Jan 2020 00:00:00 GMT",
    },
  });
}

const writeRegistry = (entries: unknown) =>
  fs.writeFile(
    path.join(root, "proxy-providers.yaml"),
    YAML.stringify({ "proxy-providers": entries }),
  );
const localPath = () => path.join(root, providers.File.path);

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "sub-store-update-"));
  await fs.mkdir(path.join(root, "profiles"));
  await fs.writeFile(
    path.join(root, "profiles", "stash.yaml"),
    YAML.stringify(profile),
  );
  await writeRegistry(providers);
});
afterEach(async () => {
  mock.restore();
  await fs.rm(root, { recursive: true, force: true });
});

function fixture() {
  const { env, entries } = createEnv({ token: settings.token });
  const messages: string[] = [];
  const log = (message: string) => messages.push(message);
  const ui = {
    askUrl: mock(() => Promise.resolve(temporary)),
    retryUpload: mock(() => Promise.resolve(true)),
    log,
    warn: log,
  };
  const sources: string[] = [];
  let failUpload = false;
  let failUpstream = false;
  const request = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (...[input, init]: Parameters<typeof fetch>) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        if (url.startsWith(settings.url + "/api/")) {
          expect(init?.method).toBe("PUT");
          expect(init?.redirect).toBe("error");
          expect(init?.body).not.toContain(temporary);
          if (failUpload && url.endsWith(fileId))
            return new Response("secret upload error", { status: 503 });
          return app.request(url, init, env);
        }
        sources.push(url);
        if (failUpstream && url === providers.Fixed.url)
          return new Response("private reason", { status: 403 });
        return subscription();
      },
      { preconnect: fetch.preconnect },
    ),
  );
  return {
    env,
    entries,
    ui,
    messages,
    sources,
    request,
    failUpload: (value = true) => {
      failUpload = value;
    },
    failUpstream: () => {
      failUpstream = true;
    },
  };
}

test("update publishes native references with private raw snapshots and no ephemeral URL", async () => {
  const { env, entries, ui, messages, sources } = fixture();
  expect(await update(root, settings, ui)).toEqual({
    updated: 2,
    failed: 0,
    skipped: 0,
    published: 1,
  });
  expect(sources).toEqual([providers.Fixed.url, temporary]);
  expect(ui.askUrl).toHaveBeenCalledTimes(1);
  const local = await readLocal(localPath(), fileId);
  expect(local?.pending).toBe(false);
  expect(local?.snapshot).toMatchObject({
    proxies: [{ name: "Node", type: "direct" }],
    profileWebPageUrl: webPage,
    userinfo,
  });
  expect((await fs.stat(localPath())).mode & 0o777).toBe(0o600);
  expect((await fs.stat(path.dirname(localPath()))).mode & 0o777).toBe(0o700);
  expect(await fs.readFile(localPath(), "utf8")).not.toContain(temporary);
  expect([...entries.values()].join(" ")).not.toContain(temporary);
  expect([...entries.values()].join(" ")).not.toContain(
    "private-upstream-cookie",
  );
  expect(messages.join(" ")).not.toContain(temporary);
  const response = await app.request(
    `/subs/${profileId}/stash.yaml`,
    undefined,
    env,
  );
  const yaml = await response.text();
  expect(yaml).not.toContain(providers.Fixed.url);
  expect(yaml).not.toContain("Node");
  expect(YAML.parse(yaml)).toHaveProperty(
    "proxy-providers.File.url",
    `${settings.url}/proxy-providers/${fileId}/mihomo.yaml`,
  );
  const document = await app.request(
    `/proxy-providers/${fileId}/mihomo.yaml`,
    undefined,
    env,
  );
  expect(YAML.parse(await document.text())).toHaveProperty(
    "proxies.0.name",
    "[File] Node",
  );
  expect(document.headers.get("Profile-Web-Page-Url")).toBe(webPage);
  expect(document.headers.get("Subscription-Userinfo")).toBe(userinfo);
  expect(document.headers.has("Set-Cookie")).toBe(false);
});

test("empty input and failed HTTP updates preserve both snapshots while allowing definition changes", async () => {
  const { entries, ui, failUpstream, sources, messages } = fixture();
  await update(root, settings, ui);
  const before = new Map(entries);
  const original = await fs.readFile(localPath(), "utf8");
  await writeRegistry({
    ...providers,
    File: { ...providers.File, override: { "additional-prefix": "New " } },
  });
  failUpstream();
  ui.askUrl.mockResolvedValue("");
  expect(await update(root, settings, ui)).toEqual({
    updated: 0,
    skipped: 1,
    failed: 1,
    published: 1,
  });
  expect(messages.join(" ")).toContain("Skipped");
  expect(messages.join(" ")).toContain("403");
  expect(messages.join(" ")).not.toContain("private reason");
  expect(sources).toEqual([
    providers.Fixed.url,
    temporary,
    providers.Fixed.url,
  ]);
  expect(await fs.readFile(localPath(), "utf8")).toBe(original);
  for (const id of [fixedId, fileId])
    expect(entries.get(`snapshots/${id}`)).toBe(before.get(`snapshots/${id}`));
  expect(entries.get(`providers/${fileId}`)).toContain("New ");
});

test("a failed upload is retried from disk without a second single-use request", async () => {
  const { ui, sources, failUpload, messages, entries, env } = fixture();
  failUpload();
  expect(await update(root, settings, ui)).toEqual({
    updated: 1,
    failed: 1,
    skipped: 0,
    published: 0,
  });
  const previous = await readLocal(localPath(), fileId);
  expect(previous?.pending).toBe(true);
  expect(entries.has(`artifacts/${profileId}/stash.yaml`)).toBe(false);
  expect(messages.join(" ")).not.toContain("secret upload error");
  failUpload(false);
  expect(await update(root, settings, ui)).toEqual({
    updated: 2,
    failed: 0,
    skipped: 0,
    published: 1,
  });
  expect(ui.retryUpload).toHaveBeenCalledTimes(1);
  expect(ui.askUrl).toHaveBeenCalledTimes(1);
  expect(sources.filter((url) => url === temporary)).toHaveLength(1);
  expect(await readLocal(localPath(), fileId)).toEqual({
    snapshot: previous!.snapshot,
    pending: false,
  });
  const head = await app.request(
    `/proxy-providers/${fileId}/mihomo.yaml`,
    { method: "HEAD" },
    env,
  );
  expect(head.headers.get("Profile-Web-Page-Url")).toBe(webPage);
  expect(head.headers.get("Subscription-Userinfo")).toBe(userinfo);
});

test("native YAML mappings keep include-all-providers and block publication until ready", async () => {
  const { ui, entries } = fixture();
  const file = path.join(root, "profiles", "stash.yaml");
  const yaml = `
__sub-store: { id: ${profileId}, target: stash }
__defaults: &remote
  interval: 7200
proxy-providers:
  File:
    <<: *remote
    url: ${settings.url}/proxy-providers/${fileId}/mihomo.yaml
    path: ./client/manual.yaml
  Fixed:
    <<: *remote
    url: ${settings.url}/proxy-providers/${fixedId}/mihomo.yaml
    path: ./client/auto.yaml
proxy-groups:
  - { name: Auto, type: smart, include-all-providers: true }
`;
  await fs.writeFile(file, yaml);
  const key = `artifacts/${profileId}/stash.yaml`;
  ui.askUrl.mockResolvedValueOnce("");
  expect((await update(root, settings, ui)).published).toBe(0);
  expect(entries.has(key)).toBe(false);
  expect((await update(root, settings, ui)).published).toBe(1);
  const body = YAML.parse(entries.get(key)!) as Record<string, unknown>;
  const input = YAML.parse(yaml, { merge: true }) as Record<string, unknown>;
  expect(Object.keys(body)).toEqual(["proxy-providers", "proxy-groups"]);
  expect(body).toEqual({
    "proxy-providers": input["proxy-providers"],
    "proxy-groups": input["proxy-groups"],
  });
  expect(await fs.readFile(file, "utf8")).toBe(yaml);
});

test("uninitialized file providers block only affected profiles", async () => {
  const { ui, entries } = fixture();
  const otherId = crypto.randomUUID();
  await fs.writeFile(
    path.join(root, "profiles", "other.yaml"),
    YAML.stringify({
      "__sub-store": { id: otherId, target: "stash" },
      "proxy-providers": { Fixed: nativeProviders.Fixed },
    }),
  );
  ui.askUrl.mockResolvedValue("");
  expect(await update(root, settings, ui)).toEqual({
    updated: 1,
    skipped: 0,
    failed: 1,
    published: 1,
  });
  expect(entries.has(`artifacts/${profileId}/stash.yaml`)).toBe(false);
  expect(entries.has(`artifacts/${otherId}/stash.yaml`)).toBe(true);
  expect(await fs.exists(localPath())).toBe(false);
});

test("a bad profile or duplicate profile pair fails before prompting or publishing", async () => {
  const { request, ui } = fixture();
  const other = path.join(root, "profiles", "other.yaml");
  await fs.writeFile(other, YAML.stringify(profile));
  await expect(update(root, settings, ui)).rejects.toThrow(
    "duplicate ID and target",
  );
  await fs.writeFile(
    other,
    YAML.stringify({
      ...profile,
      "__sub-store": { id: crypto.randomUUID(), target: "stash" },
      "proxy-providers": ["Fixed"],
    }),
  );
  await expect(update(root, settings, ui)).rejects.toThrow(
    /proxy-providers.*mapping/,
  );
  await fs.writeFile(
    other,
    YAML.stringify({
      ...profile,
      "__sub-store": { id: crypto.randomUUID(), target: "stash" },
      "proxy-providers": {
        Unknown: {
          url: `${settings.url}/proxy-providers/${fixedId}/mihomo.yaml`,
        },
      },
    }),
  );
  await expect(update(root, settings, ui)).rejects.toThrow(
    "Unknown proxy-providers",
  );
  await fs.writeFile(
    other,
    YAML.stringify({
      "__sub-store": { id: crypto.randomUUID(), target: "stash" },
      "proxy-providers": { Fixed: { url: providers.Fixed.url } },
    }),
  );
  await expect(update(root, settings, ui)).rejects.toThrow(
    /proxy-providers\[0\].url.*Worker/,
  );
  expect(request).not.toHaveBeenCalled();
  expect(ui.askUrl).not.toHaveBeenCalled();
});

test("duplicate IDs, aliases of the same path and unsafe paths fail before any download", async () => {
  const { request, ui } = fixture();
  for (const extra of [
    { "__sub-store": { id: fixedId } },
    { path: "proxy-providers/./fixed.yaml" },
    { path: "profiles/stash.yaml" },
    { path: "proxy-providers.yaml" },
    { path: "../outside.yaml" },
  ]) {
    await writeRegistry({
      ...providers,
      File: { ...providers.File, ...extra },
    });
    await expect(update(root, settings, ui)).rejects.toThrow();
  }
  await writeRegistry(providers);
  await fs.symlink(root, path.dirname(localPath()));
  await expect(update(root, settings, ui)).rejects.toThrow("symlink");
  expect(request).not.toHaveBeenCalled();
  expect(ui.askUrl).not.toHaveBeenCalled();
});

test("local files cannot symlink to a credential or serve a different provider ID", async () => {
  const { ui } = fixture();
  await update(root, settings, ui);
  await expect(readLocal(localPath(), fixedId)).rejects.toThrow(
    "different provider ID",
  );
  await fs.unlink(localPath());
  await fs.symlink(path.join(root, "proxy-providers.yaml"), localPath());
  await expect(readLocal(localPath(), fileId)).rejects.toThrow();
});

test("publishing requires HTTPS or loopback, rejects redirects and checks payload size before sending", async () => {
  for (const value of [
    "http://example.com",
    "https://host.invalid/path",
    "https://name:password@host.invalid",
    "invalid",
  ])
    expect(() => publishOrigin(value)).toThrow();
  expect(publishOrigin("http://127.0.0.1:8787").origin).toBe(
    "http://127.0.0.1:8787",
  );
  const request = spyOn(globalThis, "fetch").mockResolvedValue(
    new Response("private", { status: 401 }),
  );
  await expect(
    upload(settings, "/api/test", "a".repeat(MAX_UPLOAD_BYTES)),
  ).rejects.toThrow("exceeds");
  expect(request).not.toHaveBeenCalled();
  await expect(upload(settings, "/api/test", "test")).rejects.toThrow(
    "publish.token",
  );
  expect(request.mock.calls[0]![1]?.redirect).toBe("error");
});

test("file-only credentials and quota endpoints stay local", async () => {
  const { ui, entries } = fixture();
  await writeRegistry({
    ...providers,
    File: {
      ...providers.File,
      headers: { Authorization: "private-file-header" },
      "__sub-store": {
        id: fileId,
        bwcounter: "https://quota.test/private-account",
      },
    },
  });
  expect((await update(root, settings, ui)).updated).toBe(2);
  expect([...entries.values()].join(" ")).not.toMatch(
    /private-file-header|private-account/,
  );
  expect(await fs.readFile(localPath(), "utf8")).not.toMatch(
    /private-file-header|private-account/,
  );
});

test("cancelling a prompt leaves this provider and later profiles untouched", async () => {
  const { ui, entries, sources } = fixture();
  ui.askUrl.mockRejectedValue(new Error("cancel"));
  await expect(update(root, settings, ui)).rejects.toThrow("cancel");
  expect(sources).toEqual([providers.Fixed.url]);
  expect(entries.has(`providers/${fileId}`)).toBe(false);
  expect(entries.has(`artifacts/${profileId}/stash.yaml`)).toBe(false);
});
