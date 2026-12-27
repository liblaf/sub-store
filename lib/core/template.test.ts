import { expect, test } from "bun:test";

import YAML from "yaml";

import { PROFILE_SCHEMA } from "./profile";
import type { Registry } from "./provider";
import { renderProfile } from "./template";

const origin = new URL("https://worker.test");
const registry: Registry = {
  A: {
    type: "http",
    path: "./providers/A.yaml",
    url: "https://private.test/source",
    headers: { Authorization: "secret" },
    "__sub-store": {
      id: "0123456789ABCDEFGHJK",
      bwcounter: "https://private.test/counter",
    },
    override: { "additional-prefix": "prefix" },
  },
  B: {
    type: "file",
    path: "./providers/B.yaml",
    "__sub-store": { id: "0123456789ABCDEFGHJM" },
  },
  Unshared: {
    type: "file",
    path: "./providers/C.yaml",
    "__sub-store": { id: "0123456789ABCDEFGHJN" },
  },
};
function profile(extra: Record<string, unknown> = {}) {
  return PROFILE_SCHEMA.parse({
    "__sub-store": { id: "0123456789ABCDEFGHJP", target: "mihomo" },
    __private: { url: "private" },
    "proxy-providers": ["B", "A"],
    proxies: [{ name: "Static", type: "direct" }],
    "proxy-groups": [
      {
        name: "Select",
        type: "select",
        proxies: ["Static", "Auto"],
        use: ["A"],
        filter: "(?i)US",
        __private: "secret",
      },
      {
        name: "Auto",
        type: "url-test",
        "include-all-providers": true,
        "exclude-filter": "test",
      },
    ],
    rules: ["MATCH,Select"],
    ...extra,
  });
}

test("Mihomo keeps group membership dynamic and shares only requested providers", () => {
  const input = profile();
  const before = structuredClone(input);
  const text = renderProfile(input, registry, origin);
  const result = YAML.parse(text) as Record<string, unknown>;
  expect(result["proxy-providers"]).toEqual({
    A: {
      type: "http",
      proxy: "DIRECT",
      url: "https://worker.test/proxy-providers/0123456789ABCDEFGHJK/mihomo.yaml",
      path: "./providers/A.yaml",
      interval: 86400,
    },
    B: {
      type: "http",
      proxy: "DIRECT",
      url: "https://worker.test/proxy-providers/0123456789ABCDEFGHJM/mihomo.yaml",
      path: "./providers/B.yaml",
      interval: 86400,
    },
  });
  expect(result.proxies).toEqual(input.proxies);
  expect(result).toHaveProperty(
    "proxy-groups.0",
    expect.objectContaining({
      use: ["A"],
      filter: "(?i)US",
      proxies: ["Static", "Auto"],
    }),
  );
  expect(result).toHaveProperty(
    "proxy-groups.1",
    expect.objectContaining({
      "include-all-providers": true,
      "exclude-filter": "test",
    }),
  );
  expect(text).not.toMatch(
    /secret|private|__sub-store|override|Unshared|prefix|\$info/,
  );
  expect(input).toEqual(before);
});

test.each(["mihomo", "mihomo-smart"])(
  "%s keeps native provider settings separate from registry credentials",
  (target) => {
    const providers = {
      A: {
        type: "http",
        url: "https://worker.test/proxy-providers/0123456789ABCDEFGHJK/mihomo.yaml",
        path: "./client/A.yaml",
        proxy: "DIRECT",
        interval: 3600,
        "health-check": { enable: true, url: "https://example.test/ping" },
      },
    };
    const input = profile({
      "__sub-store": { id: "0123456789ABCDEFGHJP", target },
      "proxy-providers": providers,
    });
    const body = renderProfile(input, registry, origin);
    expect(YAML.parse(body)).toHaveProperty("proxy-providers", providers);
    expect(body).not.toMatch(/private\.test|Authorization|secret|__sub-store/);
  },
);

test("native providers cannot point to a private source or a different Worker provider", () => {
  for (const url of [
    "https://private.test/source",
    "https://worker.test/proxy-providers/0123456789ABCDEFGHJM/mihomo.yaml",
  ]) {
    const input = profile({ "proxy-providers": { A: { type: "http", url } } });
    expect(() => renderProfile(input, registry, origin)).toThrow(
      /proxy-providers\[0\].url.*Worker/,
    );
  }
});

test("Stash uses a remote list with explicit membership, native settings and no local sources", () => {
  const body = renderProfile(
    profile({
      "__sub-store": { id: "0123456789ABCDEFGHJP", target: "stash" },
      "proxy-groups": [
        {
          name: "Select",
          type: "smart",
          "include-all-providers": true,
          "policy-priority": "US:1.2",
        },
      ],
    }),
    registry,
    origin,
  );
  const result = YAML.parse(body) as Record<string, unknown>;
  expect(result).toHaveProperty("proxy-groups.0", {
    name: "Select",
    type: "smart",
    "policy-priority": "US:1.2",
    proxies: [],
    use: ["B", "A"],
  });
  expect(result).toHaveProperty("proxy-providers.B", {
    url: "https://worker.test/proxy-providers/0123456789ABCDEFGHJM/mihomo.yaml",
    path: "./providers/B.yaml",
    interval: 86400,
  });
});

test("bad references, duplicate names and cycles fail before upload", () => {
  const group = { type: "select", name: "Select" };
  for (const extra of [
    { "proxy-providers": ["Unknown"] },
    { "proxy-providers": ["A", "A"] },
    { "proxy-providers": ["B"] },
    { "proxy-groups": [{ ...group, use: ["Unshared"] }] },
    { "proxy-groups": [{ ...group, proxies: ["A"] }] },
    { "proxy-groups": [{ ...group, proxies: ["Missing"] }] },
    { "proxy-groups": [{ ...group, proxies: ["Select"] }] },
    { "proxy-groups": [{ ...group, "empty-fallback": "Missing" }] },
    {
      "proxy-groups": [{ ...group, proxies: ["Static"] }],
      proxies: [{ name: "Static", type: "direct", "dialer-proxy": "Select" }],
    },
    {
      proxies: [{ name: "Static", type: "direct", "dialer-proxy": "Missing" }],
    },
    { proxies: [{ name: "A", type: "direct" }] },
    { rules: ["MATCH,Missing"] },
    { rules: ["RULE-SET,Missing,Select"] },
    { "proxy-groups": [{ ...group, type: "smart", use: ["A"] }] },
  ])
    expect(() => renderProfile(profile(extra), registry, origin)).toThrow();
});

test("the profile schema rejects private provider definitions, old metadata and synthetic info groups", () => {
  expect(() => profile({ "proxy-providers": registry })).toThrow();
  expect(() => profile({ "proxy-providers": { A: registry.A } })).toThrow();
  expect(() =>
    profile({ "__sub-store": { id: "invalid", target: "stash" } }),
  ).toThrow();
  expect(() =>
    profile({
      "proxy-groups": [{ type: "select", name: "Info", use: ["$info"] }],
    }),
  ).toThrow();
});
