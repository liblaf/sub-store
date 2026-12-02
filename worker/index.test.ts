import { describe, expect, test } from "bun:test";

import app from "./index";

type Metadata = { headers?: Record<string, string> };

function createEnv(entries: Record<string, { body: string; metadata?: Metadata }>): Env {
  return {
    KV: {
      async getWithMetadata(
        key: string,
      ): Promise<KVNamespaceGetWithMetadataResult<string, Metadata>> {
        const entry = entries[key];
        return entry
          ? { value: entry.body, metadata: entry.metadata ?? null, cacheStatus: null }
          : { value: null, metadata: null, cacheStatus: null };
      },
    } as KVNamespace,
    SUB_STORE_API_TOKEN: "test-token",
  };
}

describe("subscription artifacts", (): void => {
  const id = "0123456789ABCDEFGHJK";
  const legacyId = "00000000-0000-4000-8000-000000000000";
  const env = createEnv({
    [`artifacts/${id}/mihomo.yaml`]: {
      body: "proxies: []\n",
      metadata: {
        headers: {
          "Subscription-Userinfo": "upload=1; download=2; total=3; expire=4",
        },
      },
    },
    [`artifacts/${id}/stash.yaml`]: {
      body: "proxy-groups: []\n",
    },
    [`artifacts/${id}/mihomo-smart.yaml`]: {
      body: "proxy-groups: [{name: Smart, type: smart, proxies: [DIRECT]}]\n",
      metadata: {
        headers: {
          "Content-Disposition": "attachment; filename*=UTF-8''Custom",
          "Profile-Update-Interval": "12",
          "Profile-Web-Page-Url": "https://example.test/account",
          "Subscription-Userinfo": "upload=5; total=6",
        },
      },
    },
    [`artifacts/${legacyId}/stash.yaml`]: {
      body: "proxy-groups: []\n",
    },
  });

  test("serves Mihomo through its bearer path with stored metadata and default headers", async (): Promise<void> => {
    const response = await app.request(
      `https://example.test/subs/${id}/mihomo.yaml`,
      undefined,
      env,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/yaml");
    expect(response.headers.get("Content-Disposition")).toBe(
      "attachment; filename*=UTF-8''mihomo.yaml",
    );
    expect(response.headers.get("Profile-Update-Interval")).toBe("24");
    expect(response.headers.get("Profile-Web-Page-Url")).toBe(
      "https://github.com/liblaf/sub-store",
    );
    expect(response.headers.get("Subscription-Userinfo")).toBe(
      "upload=1; download=2; total=3; expire=4",
    );
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
    expect(await response.text()).toBe(
      `#SUBSCRIBED https://example.test/subs/${id}/mihomo.yaml\nproxies: []\n`,
    );
  });

  test("serves Stash through its bearer path with default headers", async (): Promise<void> => {
    const response = await app.request(
      `https://example.test/subs/${id}/stash.yaml`,
      undefined,
      env,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/yaml");
    expect(response.headers.get("Content-Disposition")).toBe(
      "attachment; filename*=UTF-8''stash.yaml",
    );
    expect(response.headers.get("Profile-Update-Interval")).toBe("24");
    expect(response.headers.get("Profile-Web-Page-Url")).toBe(
      "https://github.com/liblaf/sub-store",
    );
    expect(await response.text()).toBe(
      `#SUBSCRIBED https://example.test/subs/${id}/stash.yaml\nproxy-groups: []\n`,
    );
  });

  test("serves Smart through its distinct bearer path preserving stored header overrides", async (): Promise<void> => {
    const response = await app.request(
      `https://example.test/subs/${id}/mihomo-smart.yaml`,
      undefined,
      env,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/yaml");
    expect(response.headers.get("Content-Disposition")).toBe("attachment; filename*=UTF-8''Custom");
    expect(response.headers.get("Profile-Update-Interval")).toBe("12");
    expect(response.headers.get("Profile-Web-Page-Url")).toBe("https://example.test/account");
    expect(response.headers.get("Subscription-Userinfo")).toBe("upload=5; total=6");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.text()).toBe(
      `#SUBSCRIBED https://example.test/subs/${id}/mihomo-smart.yaml\nproxy-groups: [{name: Smart, type: smart, proxies: [DIRECT]}]\n`,
    );
  });

  test("defaults Content-Disposition to mihomo-smart.yaml when metadata omits it", async (): Promise<void> => {
    const smartEnv = createEnv({
      [`artifacts/${id}/mihomo-smart.yaml`]: {
        body: "proxy-groups: [{name: Smart, type: smart, proxies: [DIRECT]}]\n",
      },
    });
    const response = await app.request(
      `https://example.test/subs/${id}/mihomo-smart.yaml`,
      undefined,
      smartEnv,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toBe(
      "attachment; filename*=UTF-8''mihomo-smart.yaml",
    );
    expect(response.headers.get("Profile-Update-Interval")).toBe("24");
    expect(response.headers.get("Profile-Web-Page-Url")).toBe(
      "https://github.com/liblaf/sub-store",
    );
  });

  test("continues to serve existing UUID bearer paths", async (): Promise<void> => {
    const response = await app.request(
      `https://example.test/subs/${legacyId}/stash.yaml`,
      undefined,
      env,
    );

    expect(response.status).toBe(200);
    expect((await response.text()).split("\n", 1)).toEqual([
      `#SUBSCRIBED https://example.test/subs/${legacyId}/stash.yaml`,
    ]);
  });

  test("uses the custom request origin instead of forwarded headers in subscription markers", async (): Promise<void> => {
    const response = await app.request(
      `https://subscriptions.example.test:8443/subs/${id}/stash.yaml?ignored=true`,
      {
        headers: {
          Forwarded: "host=forwarded.example.test;proto=http",
          "X-Forwarded-Host": "forwarded.example.test",
          "X-Forwarded-Proto": "http",
        },
      },
      env,
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toBe(
      `#SUBSCRIBED https://subscriptions.example.test:8443/subs/${id}/stash.yaml\nproxy-groups: []\n`,
    );
  });

  test("returns 404 for absent, invalid, and unsupported artifact locators", async (): Promise<void> => {
    for (const path of [
      `/subs/10000000-0000-4000-8000-000000000000/stash.yaml`,
      "/subs/not-a-profile-id/mihomo.yaml",
      `/subs/${id}/other.yaml`,
      `/subscribe/mihomo.yaml?id=${id}`,
    ]) {
      expect((await app.request(`https://example.test${path}`, undefined, env)).status).toBe(404);
    }
  });
});
