import { describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import ky from "ky";
import YAML from "yaml";

import { MihomoBuilder } from "@/lib/formats/mihomo/builder";
import { MIHOMO_CONFIG_SCHEMA } from "@/lib/formats/mihomo/schema";
import type { MihomoProxy } from "@/lib/formats/mihomo/schema";
import { StashBuilder } from "@/lib/formats/stash/builder";
import { STASH_CONFIG_SCHEMA } from "@/lib/formats/stash/schema";
import { fetcher } from "@/lib/utils";
import { Fetcher } from "@/lib/utils/cache-fetch";

import { unwrapProxies } from "./builder";
import { PROFILE_SCHEMA } from "./profile";
import type { ProfileTarget } from "./profile";
import type { ProxyWrapper } from "./proxy";
import { renderProfile } from "./template";

// Exercise native rendering without requiring the external Mihomo executable.
class RenderMihomoBuilder extends MihomoBuilder {
  public override render(
    providers: ReadonlyMap<string, ProxyWrapper<MihomoProxy>[]>,
    infoProxies: ProxyWrapper<MihomoProxy>[],
  ): Promise<string> {
    return Promise.try(renderProfile, {
      profile: this.profile,
      providers: new Map(
        [...providers].map(([name, proxies]) => [name, unwrapProxies(proxies)]),
      ),
      infoProxies: unwrapProxies(infoProxies),
      schema: MIHOMO_CONFIG_SCHEMA,
    });
  }
}

const subscriptionUrl = "https://subscription.example.invalid/private-token";
const counterUrl =
  "https://counter.example.invalid/private-token?password=secret";

function createBuilder(target: ProfileTarget) {
  const profile = PROFILE_SCHEMA.parse({
    "__sub-store": { target },
    "proxy-providers": {
      Counter: {
        url: subscriptionUrl,
        "__sub-store": { bwcounter: counterUrl },
      },
    },
    "proxy-groups": [{ name: "Information", type: "select", use: ["$info"] }],
  });
  return target === "mihomo"
    ? new RenderMihomoBuilder({ profile })
    : new StashBuilder({ profile });
}

function subscriptionResponse(header?: string): Response {
  return new Response("proxies:\n  - name: Example Node\n    type: direct\n", {
    headers: {
      Date: "Tue, 01 Sep 2026 12:00:00 GMT",
      ...(header === undefined ? {} : { "Subscription-Userinfo": header }),
    },
  });
}

for (const target of ["mihomo", "stash"] as const) {
  describe(`${target} bwcounter integration`, () => {
    const schema =
      target === "mihomo" ? MIHOMO_CONFIG_SCHEMA : STASH_CONFIG_SCHEMA;
    for (const header of [undefined, "ignored=1; total=NaN"]) {
      test(`renders API quota and reset with ${header === undefined ? "missing" : "invalid"} header`, async () => {
        using fetch = spyOn(fetcher, "fetch")
          .mockRejectedValue(new Error("Unexpected test request"))
          .mockResolvedValueOnce(subscriptionResponse(header))
          .mockResolvedValueOnce(
            Response.json({
              monthly_bw_limit_b: 200,
              bw_counter_b: 50,
              bw_reset_day_of_month: 15,
            }),
          );
        const artifact = await createBuilder(target).build();
        const config = schema.parse(YAML.parse(artifact.body));
        const names = [
          "[Counter] 📊 150 B / 200 B (75%)",
          "[Counter] 🔁 15",
          "[Counter] 📥 2026-09-01",
        ];
        expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
          subscriptionUrl,
          counterUrl,
        ]);
        expect(config["proxy-groups"]).toEqual([
          { name: "Information", type: "select", proxies: names },
        ]);
        expect(config.proxies.map(({ name }) => name)).toEqual([
          "Example Node",
          ...names,
        ]);
        expect(artifact.metadata.headers).toEqual({
          "Subscription-Userinfo": "upload=0; download=50; total=200",
        });
        expect(artifact.body).not.toContain("⌛");
        expect(artifact.body).not.toContain(counterUrl);
      });
    }

    test("retains recognized subscription header precedence", async () => {
      using fetch = spyOn(fetcher, "fetch").mockResolvedValue(
        subscriptionResponse("upload=20; download=30; total=100"),
      );
      const artifact = await createBuilder(target).build();
      const config = schema.parse(YAML.parse(artifact.body));
      expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
        subscriptionUrl,
      ]);
      expect(config["proxy-groups"][0]!.proxies).toEqual([
        "[Counter] 📊 50.0 B / 100 B (50%)",
        "[Counter] 📥 2026-09-01",
      ]);
      expect(artifact.metadata.headers).toEqual({
        "Subscription-Userinfo": "upload=20; download=30; total=100",
      });
    });

    test.each(["subscription", "counter"] as const)(
      "marks exhausted info nodes when only the %s response is stale",
      async (source): Promise<void> => {
        const directory = await mkdtemp(
          path.join(os.tmpdir(), "sub-store-info-"),
        );
        const staleUrl =
          source === "subscription" ? subscriptionUrl : counterUrl;
        let fail = false;
        const cachedFetcher = new Fetcher(
          ky.create({
            retry: 0,
            fetch: ({ url }) => {
              if (fail && url === staleUrl)
                return Promise.reject(new TypeError("offline"));
              return Promise.resolve(
                url === subscriptionUrl
                  ? subscriptionResponse()
                  : Response.json({
                      monthly_bw_limit_b: 200,
                      bw_counter_b: 200,
                      bw_reset_day_of_month: 15,
                    }),
              );
            },
          }),
          directory,
        );
        try {
          await cachedFetcher.fetch(
            staleUrl,
            source === "subscription"
              ? { headers: { "User-Agent": "clash.meta" } }
              : undefined,
          );
          const [file] = await readdir(directory);
          const cacheFile = path.join(directory, file!);
          const cached = JSON.parse(await readFile(cacheFile, "utf-8")) as {
            storedAt: number;
          };
          cached.storedAt = 0;
          await writeFile(cacheFile, JSON.stringify(cached));
          fail = true;
          using fetch = spyOn(fetcher, "fetch").mockImplementation(
            cachedFetcher.fetch.bind(cachedFetcher),
          );

          const artifact = await createBuilder(target).build();
          expect(fetch).toHaveBeenCalledTimes(2);
          const config = schema.parse(YAML.parse(artifact.body));
          const names = [
            "[Counter] 🔴 ⚠️ 📊 0.00 B / 200 B (0%)",
            "[Counter] 🔴 ⚠️ 🔁 15",
            "[Counter] 🔴 ⚠️ 📥 2026-09-01",
          ];
          expect(config["proxy-groups"][0]!.proxies).toEqual(names);
          expect(config.proxies.map(({ name }) => name)).toEqual([
            "Example Node",
            ...names,
          ]);
          expect(artifact.metadata.headers).toEqual({
            "Subscription-Userinfo": "upload=0; download=200; total=200",
          });
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      },
    );

    test("withholds configured API credentials and diagnostics on failure", async () => {
      using fetch = spyOn(fetcher, "fetch")
        .mockResolvedValueOnce(subscriptionResponse())
        .mockRejectedValueOnce(new Error(`Upstream failure: ${counterUrl}`));
      let failure: unknown;
      try {
        await createBuilder(target).build();
      } catch (error) {
        failure = error;
      }
      expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
        subscriptionUrl,
        counterUrl,
      ]);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toContain("proxy-providers[0]");
      expect((failure as Error).message).toContain("bwcounter");
      expect(String(failure)).not.toContain("private-token");
      expect(String(failure)).not.toContain("password");
      expect(String(failure)).not.toContain("Upstream failure");
      expect((failure as Error).cause).toBeUndefined();
    });
  });
}
