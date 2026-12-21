import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import ky from "ky";
import YAML from "yaml";

import { MihomoBuilder } from "@/lib/formats/mihomo/builder";
import { StashBuilder } from "@/lib/formats/stash/builder";
import { STASH_CONFIG_SCHEMA } from "@/lib/formats/stash/schema";
import { publishProfiles } from "@/lib/publish";
import { ARTIFACT_UPLOAD_SCHEMA } from "@/lib/publish/schema";
import { fetcher } from "@/lib/utils";
import { Fetcher } from "@/lib/utils/cache-fetch";
import { createEnv } from "@/tests/worker/test-env";
import app from "@/worker";

const artifact = (
  body: string,
  header = "value",
): { body: string; metadata: { headers: Record<string, string> } } => ({
  body,
  metadata: { headers: { "Subscription-Userinfo": header } },
});

const profile = (
  id: string,
  target: "mihomo" | "mihomo-smart" | "stash" = "mihomo",
  providers: Record<string, unknown> = {},
): string =>
  YAML.stringify({
    "__sub-store": { id, target },
    proxies: [],
    "proxy-groups": [],
    "proxy-providers": providers,
  });

const temporaryDirectories: string[] = [];
const makeDirectory = async (): Promise<string> => {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "sub-store-publish-test-"),
  );
  temporaryDirectories.push(directory);
  return directory;
};

afterEach(async (): Promise<void> => {
  mock.restore();
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
});

function stubBuilders(): void {
  spyOn(MihomoBuilder.prototype, "build").mockResolvedValue(artifact("mihomo"));
  spyOn(StashBuilder.prototype, "build").mockResolvedValue(artifact("stash"));
}

function mockFetch(
  handler: (request: Request) => Response | Promise<Response>,
): void {
  const handle = async (input: Request | URL | string, init?: RequestInit) => {
    const request =
      input instanceof Request
        ? new Request(input, init)
        : new Request(String(input), init);
    return handler(request);
  };
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(handle, { preconnect: fetch.preconnect }),
  );
}

describe("publishProfiles", () => {
  test("publishes and serves a Stash Smart group with subscription headers", async () => {
    const directory = await makeDirectory();
    const file = path.join(directory, "stash.yaml");
    const id = "0123456789ABCDEFGHJK";
    await fs.writeFile(
      file,
      YAML.stringify({
        "__sub-store": {
          id,
          target: "stash",
          name: "我的订阅 '()*",
          "update-interval": 12,
          "web-page-url": "https://example.test/账户",
        },
        "proxy-providers": {
          Example: { url: "https://example.invalid/subscription" },
        },
        "proxy-groups": [
          {
            name: "Auto",
            type: "smart",
            use: ["Example"],
            "policy-priority": "Node:0.8",
          },
        ],
      }),
    );
    spyOn(fetcher, "fetch").mockResolvedValue(
      new Response("proxies: [{name: Node, type: direct}]", {
        headers: {
          "Subscription-Userinfo": "upload=1; download=2; total=3; expire=4",
        },
      }),
    );
    const { env, entries } = createEnv({ token: "secret" });
    mockFetch((request) => app.fetch(request, env));

    await expect(
      publishProfiles(file, { url: "https://example.test", token: "secret" }),
    ).resolves.toBe(1);
    expect(entries.size).toBe(1);
    const response = await app.request(
      `https://example.test/subs/${id}/stash.yaml`,
      undefined,
      env,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toBe(
      "attachment; filename*=UTF-8''%E6%88%91%E7%9A%84%E8%AE%A2%E9%98%85%20%27%28%29%2A",
    );
    expect(response.headers.get("Profile-Update-Interval")).toBe("12");
    expect(response.headers.get("Profile-Web-Page-Url")).toBe(
      "https://example.test/%E8%B4%A6%E6%88%B7",
    );
    expect(response.headers.get("Subscription-Userinfo")).toBe(
      "upload=1; download=2; total=3; expire=4",
    );
    const body = await response.text();
    expect(
      body.startsWith(
        `#SUBSCRIBED https://example.test/subs/${id}/stash.yaml\n`,
      ),
    ).toBe(true);
    const config = STASH_CONFIG_SCHEMA.parse(YAML.parse(body));
    expect(config).not.toHaveProperty("__sub-store");
    expect(config.proxies).toContainEqual({ name: "Node", type: "direct" });
    expect(config["proxy-groups"]).toEqual([
      {
        name: "Auto",
        type: "smart",
        proxies: ["Node"],
        "policy-priority": "Node:0.8",
      },
    ]);
  });

  test("serves default Worker headers and aggregated Subscription-Userinfo across mixed providers", async () => {
    const directory = await makeDirectory();
    const file = path.join(directory, "stash.yaml");
    const id = "0123456789ABCDEFGHJK";
    await fs.writeFile(
      file,
      YAML.stringify({
        "__sub-store": { id, target: "stash" },
        "proxy-providers": {
          Expiring: { url: "https://example.invalid/expiring" },
          Perpetual: { url: "https://example.invalid/perpetual" },
          Counter: {
            url: "https://example.invalid/counter",
            "__sub-store": { bwcounter: "https://example.invalid/bwcounter" },
          },
        },
      }),
    );
    spyOn(fetcher, "fetch").mockImplementation((url) =>
      Promise.try(() => {
        switch (String(url)) {
          case "https://example.invalid/expiring":
            return new Response("proxies: [{name: NodeA, type: direct}]", {
              headers: {
                "Subscription-Userinfo":
                  "upload=10; download=20; total=100; expire=1791390742",
              },
            });
          case "https://example.invalid/perpetual":
            return new Response("proxies: [{name: NodeB, type: direct}]", {
              headers: {
                "Subscription-Userinfo":
                  "upload=5; download=15; total=200; expire=",
              },
            });
          case "https://example.invalid/counter":
            return new Response("proxies: [{name: NodeC, type: direct}]");
          case "https://example.invalid/bwcounter":
            return Response.json({
              monthly_bw_limit_b: 500,
              bw_counter_b: 100,
              bw_reset_day_of_month: 15,
            });
          default:
            throw new Error(`Unexpected URL: ${String(url)}`);
        }
      }),
    );
    const { env } = createEnv({ token: "secret" });
    mockFetch((request) => app.fetch(request, env));

    await expect(
      publishProfiles(file, { url: "https://example.test", token: "secret" }),
    ).resolves.toBe(1);
    const response = await app.request(
      `https://example.test/subs/${id}/stash.yaml`,
      undefined,
      env,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toBe(
      "attachment; filename*=UTF-8''stash.yaml",
    );
    expect(response.headers.get("Profile-Update-Interval")).toBe("24");
    expect(response.headers.get("Profile-Web-Page-Url")).toBe(
      "https://github.com/liblaf/sub-store",
    );
    expect(response.headers.get("Subscription-Userinfo")).toBe(
      "upload=15; download=135; total=800; expire=1791390742",
    );
  });

  test("publishes only the declared target with authorization", async () => {
    const directory = await makeDirectory();
    const file = path.join(directory, "profile.yaml");
    await fs.writeFile(file, profile("0123456789ABCDEFGHJK"));
    stubBuilders();
    const requests: Request[] = [];
    mockFetch((request) => {
      requests.push(request);
      return new Response(null, { status: 204 });
    });

    await expect(
      publishProfiles(file, { url: "https://example.test/", token: "secret" }),
    ).resolves.toBe(1);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(
      "https://example.test/api/profiles/0123456789ABCDEFGHJK/artifacts",
    );
    expect(requests[0]?.method).toBe("PUT");
    expect(requests[0]?.headers.get("authorization")).toBe("Bearer secret");
    expect(requests[0]?.headers.get("content-type")).toBe("application/json");
    expect((await requests[0]!.json()) as Record<string, unknown>).toEqual({
      mihomo: artifact("mihomo"),
    });
  });

  test("groups all three targets for one ID into one upload", async () => {
    const directory = await makeDirectory();
    const id = "0123456789ABCDEFGHJK";
    await fs.writeFile(path.join(directory, "mihomo.yaml"), profile(id));
    await fs.writeFile(
      path.join(directory, "mihomo-smart.yaml"),
      profile(id, "mihomo-smart"),
    );
    await fs.writeFile(
      path.join(directory, "stash.yaml"),
      profile(id, "stash"),
    );
    const mihomo = spyOn(MihomoBuilder.prototype, "build").mockImplementation(
      function (this: MihomoBuilder) {
        return Promise.resolve(artifact(this.target));
      },
    );
    const stash = spyOn(StashBuilder.prototype, "build").mockResolvedValue(
      artifact("stash"),
    );
    const requests: Request[] = [];
    mockFetch((request) => {
      expect(mihomo).toHaveBeenCalledTimes(2);
      expect(stash).toHaveBeenCalledTimes(1);
      requests.push(request);
      return new Response(null, { status: 204 });
    });
    await expect(
      publishProfiles(directory, {
        url: "https://example.test",
        token: "token",
      }),
    ).resolves.toBe(3);
    expect(mihomo).toHaveBeenCalledTimes(2);
    expect(stash).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(1);
    expect((await requests[0]!.json()) as Record<string, unknown>).toEqual({
      mihomo: artifact("mihomo"),
      "mihomo-smart": artifact("mihomo-smart"),
      stash: artifact("stash"),
    });
  });

  test("publishes a Smart profile only under its declared target", async () => {
    const directory = await makeDirectory();
    const file = path.join(directory, "mihomo-smart.yaml");
    await fs.writeFile(file, profile("0123456789ABCDEFGHJK", "mihomo-smart"));
    const mihomo = spyOn(MihomoBuilder.prototype, "build").mockImplementation(
      function (this: MihomoBuilder) {
        return Promise.resolve(artifact(this.target));
      },
    );
    const stash = spyOn(StashBuilder.prototype, "build");
    const requests: Request[] = [];
    mockFetch((request) => {
      requests.push(request);
      return new Response(null, { status: 204 });
    });

    await expect(
      publishProfiles(file, { url: "https://example.test", token: "token" }),
    ).resolves.toBe(1);
    expect(mihomo).toHaveBeenCalledTimes(1);
    expect(stash).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
    expect(await requests[0]!.json()).toEqual({
      "mihomo-smart": artifact("mihomo-smart"),
    });
  });

  test("validates both Mihomo targets with mihomo before uploading distinct artifacts", async () => {
    const directory = await makeDirectory();
    const bin = path.join(directory, "bin");
    await fs.mkdir(bin);
    await fs.writeFile(
      path.join(bin, "mihomo"),
      '#!/bin/sh\nprintf "%s\\n" "$4" >> "${0%/*}/validated-paths"\n',
      { mode: 0o700 },
    );
    const id = "0123456789ABCDEFGHJK";
    await fs.writeFile(path.join(directory, "mihomo.yaml"), profile(id));
    await fs.writeFile(
      path.join(directory, "mihomo-smart.yaml"),
      YAML.stringify({
        "__sub-store": { id, target: "mihomo-smart" },
        "lgbm-auto-update": false,
        "proxy-groups": [
          {
            name: "Smart",
            type: "smart",
            proxies: ["DIRECT"],
            uselightgbm: false,
          },
        ],
        rules: ["MATCH,Smart"],
      }),
    );
    const requests: Request[] = [];
    mockFetch(async (request) => {
      const configs = (
        await fs.readFile(path.join(bin, "validated-paths"), "utf8")
      )
        .trim()
        .split("\n");
      expect(configs).toHaveLength(2);
      for (const config of configs) {
        expect(await fs.exists(path.dirname(config))).toBe(false);
      }
      requests.push(request);
      return new Response(null, { status: 204 });
    });
    const previousPath = process.env.PATH;
    try {
      process.env.PATH = bin;
      await expect(
        publishProfiles(directory, {
          url: "https://example.test",
          token: "token",
        }),
      ).resolves.toBe(2);
    } finally {
      process.env.PATH = previousPath;
    }
    expect(requests).toHaveLength(1);
    const artifacts = ARTIFACT_UPLOAD_SCHEMA.parse(await requests[0]!.json());
    expect(Object.keys(artifacts).sort()).toEqual(["mihomo", "mihomo-smart"]);
    expect(artifacts.mihomo?.metadata.headers).toEqual({});
    expect(artifacts["mihomo-smart"]?.metadata.headers).toEqual({});
    expect(YAML.parse(artifacts["mihomo-smart"]!.body)).toMatchObject({
      "lgbm-auto-update": false,
      "proxy-groups": [
        {
          name: "Smart",
          type: "smart",
          proxies: ["DIRECT"],
          uselightgbm: false,
        },
      ],
    });
  });

  test("publishes all and own subdirectories as two uploads containing both targets", async () => {
    const directory = await makeDirectory();
    const ids = ["0123456789ABCDEFGHJK", "0123456789ABCDEFGHJM"];
    for (const [index, name] of ["all", "own"].entries()) {
      const subdirectory = path.join(directory, name);
      await fs.mkdir(subdirectory);
      for (const target of ["mihomo", "stash"] as const) {
        await fs.writeFile(
          path.join(subdirectory, `${target}.yaml`),
          profile(ids[index]!, target),
        );
      }
    }
    const mihomo = spyOn(MihomoBuilder.prototype, "build").mockResolvedValue(
      artifact("mihomo"),
    );
    const stash = spyOn(StashBuilder.prototype, "build").mockResolvedValue(
      artifact("stash"),
    );
    const requests: Request[] = [];
    mockFetch((request) => {
      // All four profiles must build before the first upload starts.
      expect(mihomo).toHaveBeenCalledTimes(2);
      expect(stash).toHaveBeenCalledTimes(2);
      requests.push(request);
      return new Response(null, { status: 204 });
    });

    await expect(
      publishProfiles(directory, {
        url: "https://example.test",
        token: "token",
      }),
    ).resolves.toBe(4);
    expect(requests.map((request) => request.url)).toEqual(
      ids.map((id) => `https://example.test/api/profiles/${id}/artifacts`),
    );
    for (const request of requests) {
      expect(await request.json()).toEqual({
        mihomo: artifact("mihomo"),
        stash: artifact("stash"),
      });
    }
  });

  test("validates nested malformed and duplicate profiles before any build or fetch", async () => {
    const directory = await makeDirectory();
    await fs.mkdir(path.join(directory, "a-valid"));
    await fs.mkdir(path.join(directory, "z-invalid/deeper"), {
      recursive: true,
    });
    const id = "0123456789ABCDEFGHJK";
    await fs.writeFile(
      path.join(directory, "a-valid/profile.yaml"),
      profile(id),
    );
    const invalid = path.join(directory, "z-invalid/deeper/profile.yaml");
    const mihomo = spyOn(MihomoBuilder.prototype, "build");
    const stash = spyOn(StashBuilder.prototype, "build");
    const network = spyOn(globalThis, "fetch");

    for (const content of [
      "__sub-store: [invalid YAML",
      YAML.stringify({ "__sub-store": { id: "invalid", target: "stash" } }),
      profile(id),
    ]) {
      await fs.writeFile(invalid, content);
      await expect(
        publishProfiles(directory, {
          url: "https://example.test",
          token: "token",
        }),
      ).rejects.toThrow();
      expect(mihomo).not.toHaveBeenCalled();
      expect(stash).not.toHaveBeenCalled();
      expect(network).not.toHaveBeenCalled();
    }
  });

  test("builds a Stash profile without running Mihomo", async () => {
    const directory = await makeDirectory();
    const file = path.join(directory, "stash.yaml");
    await fs.writeFile(file, profile("0123456789ABCDEFGHJK", "stash"));
    const mihomo = spyOn(MihomoBuilder.prototype, "build").mockRejectedValue(
      new Error("must not run"),
    );
    spyOn(StashBuilder.prototype, "build").mockResolvedValue(artifact("stash"));
    const requests: Request[] = [];
    mockFetch((request) => {
      requests.push(request);
      return new Response(null, { status: 204 });
    });
    await publishProfiles(file, {
      url: "https://example.test",
      token: "token",
    });
    expect(mihomo).not.toHaveBeenCalled();
    expect((await requests[0]!.json()) as Record<string, unknown>).toEqual({
      stash: artifact("stash"),
    });
  });

  test("sorts directory YAML files, ignores dotfiles and non-YAML files, and handles spaces", async () => {
    const directory = await makeDirectory();
    await fs.writeFile(
      path.join(directory, "z profile.yaml"),
      profile("0123456789ABCDEFGHJK"),
    );
    await fs.writeFile(
      path.join(directory, "a profile.yaml"),
      profile("0123456789ABCDEFGHJM"),
    );
    await fs.writeFile(
      path.join(directory, ".hidden.yaml"),
      profile("0123456789ABCDEFGHJM"),
    );
    await fs.writeFile(
      path.join(directory, "ignored.txt"),
      profile("0123456789ABCDEFGHJN"),
    );
    stubBuilders();
    const urls: string[] = [];
    mockFetch((request) => {
      urls.push(request.url);
      return new Response(null, { status: 204 });
    });

    await expect(
      publishProfiles(directory, {
        url: "https://example.test",
        token: "token",
      }),
    ).resolves.toBe(2);
    expect(urls).toEqual([
      "https://example.test/api/profiles/0123456789ABCDEFGHJM/artifacts",
      "https://example.test/api/profiles/0123456789ABCDEFGHJK/artifacts",
    ]);
  });

  test("rejects empty directories and malformed or duplicate profiles before upload", async () => {
    const empty = await makeDirectory();
    const emptyFetch = spyOn(globalThis, "fetch");
    await expect(
      publishProfiles(empty, { url: "https://example.test", token: "token" }),
    ).rejects.toThrow();
    expect(emptyFetch).not.toHaveBeenCalled();

    const directory = await makeDirectory();
    await fs.writeFile(
      path.join(directory, "bad.yaml"),
      "id: bad\nproviders: []\n",
    );
    const invalidFetch = spyOn(globalThis, "fetch");
    await expect(
      publishProfiles(directory, {
        url: "https://example.test",
        token: "token",
      }),
    ).rejects.toThrow();
    expect(invalidFetch).not.toHaveBeenCalled();
    await fs.rm(path.join(directory, "bad.yaml"));
    await fs.writeFile(
      path.join(directory, "one.yaml"),
      profile("0123456789ABCDEFGHJK"),
    );
    await fs.writeFile(
      path.join(directory, "two.yaml"),
      profile("0123456789ABCDEFGHJK"),
    );
    const duplicateFetch = spyOn(globalThis, "fetch");
    const duplicateBuild = spyOn(MihomoBuilder.prototype, "build");
    await expect(
      publishProfiles(directory, {
        url: "https://example.test",
        token: "token",
      }),
    ).rejects.toThrow();
    expect(duplicateFetch).not.toHaveBeenCalled();
    expect(duplicateBuild).not.toHaveBeenCalled();
  });

  test("requires publishing metadata before any build", async () => {
    const directory = await makeDirectory();
    const file = path.join(directory, "profile.yaml");
    const builder = spyOn(StashBuilder.prototype, "build");
    const fetch = spyOn(globalThis, "fetch");
    for (const metadata of [
      undefined,
      { id: "0123456789ABCDEFGHJK" },
      { target: "stash" },
    ]) {
      await fs.writeFile(
        file,
        YAML.stringify({ "__sub-store": metadata, proxies: [] }),
      );
      await expect(
        publishProfiles(file, { url: "https://example.test", token: "token" }),
      ).rejects.toThrow(
        "Publishing requires __sub-store.id and __sub-store.target",
      );
    }
    expect(builder).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  test("validates all private publishing metadata before building or fetching", async () => {
    const directory = await makeDirectory();
    await fs.writeFile(
      path.join(directory, "a-valid.yaml"),
      profile("0123456789ABCDEFGHJK"),
    );
    const mihomo = spyOn(MihomoBuilder.prototype, "build");
    const stash = spyOn(StashBuilder.prototype, "build");
    const fetch = spyOn(globalThis, "fetch");
    for (const metadata of [
      { id: "private-invalid-id", target: "stash" },
      { id: "0123456789ABCDEFGHJM", target: "invalid" },
      { id: "0123456789ABCDEFGHJM", target: "stash", unexpected: "secret" },
      null,
    ]) {
      await fs.writeFile(
        path.join(directory, "z-invalid.yaml"),
        YAML.stringify({ "__sub-store": metadata }),
      );
      await expect(
        publishProfiles(directory, {
          url: "https://example.test",
          token: "token",
        }),
      ).rejects.toThrow();
    }
    expect(mihomo).not.toHaveBeenCalled();
    expect(stash).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  test("does not upload if a later build fails", async () => {
    const directory = await makeDirectory();
    await fs.writeFile(
      path.join(directory, "one.yaml"),
      profile("0123456789ABCDEFGHJK"),
    );
    await fs.writeFile(
      path.join(directory, "two.yaml"),
      profile("0123456789ABCDEFGHJM"),
    );
    spyOn(MihomoBuilder.prototype, "build")
      .mockResolvedValueOnce(artifact("one"))
      .mockRejectedValueOnce(new Error("private build diagnostics"));
    spyOn(StashBuilder.prototype, "build").mockResolvedValue(artifact("stash"));
    const fetch = spyOn(globalThis, "fetch");
    await expect(
      publishProfiles(directory, {
        url: "https://example.test",
        token: "token",
      }),
    ).rejects.toThrow(
      "Profile 2 of 2 (mihomo) failed to build. Unexpected error. Details withheld to protect credentials.",
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  test("publishes stale provider artifacts when the expired upstream cache cannot refresh", async () => {
    const directory = await makeDirectory();
    const cacheDirectory = path.join(directory, "cache");
    const upstream = "https://subscription.example.test/profile";
    const oldDate = "Thu, 29 Feb 2024 12:00:00 GMT";
    await fs.writeFile(
      path.join(directory, "profile.yaml"),
      profile("0123456789ABCDEFGHJK", "stash", {
        Cached: { type: "http", url: upstream },
      }),
    );

    const upstreamState = { available: true };
    let upstreamRequests = 0;
    const cachedFetcher = new Fetcher(
      ky.create({
        retry: 0,
        fetch: () => {
          upstreamRequests += 1;
          if (!upstreamState.available)
            return Promise.reject(new TypeError("offline"));
          return Promise.resolve(
            new Response(
              YAML.stringify({
                proxies: [{ name: "Cached proxy", type: "direct" }],
              }),
              { headers: { Date: oldDate } },
            ),
          );
        },
      }),
      cacheDirectory,
    );
    spyOn(fetcher, "fetch").mockImplementation(
      cachedFetcher.fetch.bind(cachedFetcher),
    );
    await fetcher.fetch(upstream, { headers: { "User-Agent": "clash.meta" } });
    const [cacheFile] = await fs.readdir(cacheDirectory);
    expect(cacheFile).toBeDefined();
    const cachePath = path.join(cacheDirectory, cacheFile!);
    const cached = JSON.parse(await fs.readFile(cachePath, "utf-8")) as {
      storedAt: number;
    };
    cached.storedAt = 0;
    await fs.writeFile(cachePath, JSON.stringify(cached));
    const cacheBeforePublish = await fs.readFile(cachePath, "utf-8");
    upstreamState.available = false;

    const uploads: Record<string, unknown>[] = [];
    mockFetch(async (request) => {
      uploads.push((await request.json()) as Record<string, unknown>);
      return new Response(null, { status: 204 });
    });

    await expect(
      publishProfiles(directory, {
        url: "https://example.test",
        token: "token",
      }),
    ).resolves.toBe(1);

    expect(upstreamRequests).toBe(2);
    expect(uploads).toHaveLength(1);
    const artifacts = uploads[0]!;
    for (const format of ["stash"]) {
      expect((artifacts[format] as { body: string }).body).toContain(
        "[Cached] ⚠️ 📥 2024-02-29",
      );
    }
    expect(await fs.readFile(cachePath, "utf-8")).toBe(cacheBeforePublish);
  });

  test("propagates HTTP failure without uploading another profile", async () => {
    const directory = await makeDirectory();
    await fs.writeFile(
      path.join(directory, "one.yaml"),
      profile("0123456789ABCDEFGHJK"),
    );
    await fs.writeFile(
      path.join(directory, "two.yaml"),
      profile("0123456789ABCDEFGHJM"),
    );
    stubBuilders();
    let calls = 0;
    mockFetch(() => {
      calls += 1;
      return new Response("private server response", { status: 500 });
    });
    await expect(
      publishProfiles(directory, {
        url: "https://example.test",
        token: "token",
      }),
    ).rejects.toThrow("Upload 1 of 2 (mihomo) failed (HTTP 500)");
    expect(calls).toBe(1);
  });

  test("uses redirect error mode", async () => {
    const directory = await makeDirectory();
    await fs.writeFile(
      path.join(directory, "one.yaml"),
      profile("0123456789ABCDEFGHJK"),
    );
    stubBuilders();
    let redirect: Request["redirect"] | undefined;
    mockFetch((request) => {
      redirect = request.redirect;
      return new Response(null, { status: 204 });
    });
    await publishProfiles(directory, {
      url: "https://example.test",
      token: "token",
    });
    expect(redirect).toBe("error");
  });

  test("identifies the failed upload without exposing a redirect URL or the profile ID", async () => {
    const directory = await makeDirectory();
    await fs.writeFile(
      path.join(directory, "one.yaml"),
      profile("0123456789ABCDEFGHJK", "stash"),
    );
    await fs.writeFile(
      path.join(directory, "two.yaml"),
      profile("0123456789ABCDEFGHJM", "stash"),
    );
    let calls = 0;
    mockFetch((request) => {
      if (++calls === 1) return new Response(null, { status: 204 });
      throw Object.assign(new TypeError(`Redirect fetching ${request.url}`), {
        code: "UnexpectedRedirect",
      });
    });
    const failure = await publishProfiles(directory, {
      url: "https://example.test",
      token: "token",
    }).catch((error: unknown) => error);
    expect(String(failure)).toMatch(
      /Upload 2 of 2.*Redirect refused.*publish\.base-url/,
    );
    expect(String(failure)).not.toContain("0123456789ABCDEFGHJM");
    expect(String(failure)).not.toContain("example.test");
  });

  test("rejects missing token and insecure non-local URLs before upload", async () => {
    const directory = await makeDirectory();
    await fs.writeFile(
      path.join(directory, "one.yaml"),
      profile("0123456789ABCDEFGHJK"),
    );
    const fetch = spyOn(globalThis, "fetch");
    await expect(
      publishProfiles(directory, {
        url: "http://example.test",
        token: "token",
      }),
    ).rejects.toThrow();
    await expect(
      publishProfiles(directory, { url: "https://example.test", token: " " }),
    ).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  test("rejects oversized artifacts before upload", async () => {
    const directory = await makeDirectory();
    await fs.writeFile(
      path.join(directory, "one.yaml"),
      profile("0123456789ABCDEFGHJK"),
    );
    spyOn(MihomoBuilder.prototype, "build").mockResolvedValue(
      artifact("x".repeat(11 * 1024 * 1024)),
    );
    spyOn(StashBuilder.prototype, "build").mockResolvedValue(artifact("stash"));
    const fetch = spyOn(globalThis, "fetch");
    await expect(
      publishProfiles(directory, {
        url: "https://example.test",
        token: "token",
      }),
    ).rejects.toThrow("Upload 1 of 1 (mihomo) exceeds the 10 MiB upload limit");
    expect(fetch).not.toHaveBeenCalled();
  });
});
