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
const providerUrls = {
  A: "https://worker.test/proxy-providers/0123456789ABCDEFGHJK/mihomo.yaml",
  B: "https://worker.test/proxy-providers/0123456789ABCDEFGHJM/mihomo.yaml",
};

function profile(extra: Record<string, unknown> = {}) {
  return PROFILE_SCHEMA.parse({
    "__sub-store": { id: "0123456789ABCDEFGHJP", target: "mihomo" },
    __private: { url: "private" },
    "proxy-providers": {
      B: {
        type: "http",
        proxy: "DIRECT",
        url: providerUrls.B,
        path: "./providers/B.yaml",
        interval: 86400,
      },
      A: {
        type: "http",
        proxy: "DIRECT",
        url: providerUrls.A,
        path: "./providers/A.yaml",
        interval: 86400,
      },
    },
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

test("Mihomo keeps native config verbatim and strips only __* fields", () => {
  const input = profile();
  const before = structuredClone(input);
  const text = renderProfile(input, registry, origin);
  const result = YAML.parse(text) as Record<string, unknown>;
  expect(result["proxy-providers"]).toEqual({
    B: {
      type: "http",
      proxy: "DIRECT",
      url: providerUrls.B,
      path: "./providers/B.yaml",
      interval: 86400,
    },
    A: {
      type: "http",
      proxy: "DIRECT",
      url: providerUrls.A,
      path: "./providers/A.yaml",
      interval: 86400,
    },
  });
  expect(result.proxies).toEqual(input.proxies);
  expect(result["proxy-groups"]).toEqual([
    {
      name: "Select",
      type: "select",
      proxies: ["Static", "Auto"],
      use: ["A"],
      filter: "(?i)US",
    },
    {
      name: "Auto",
      type: "url-test",
      "include-all-providers": true,
      "exclude-filter": "test",
    },
  ]);
  expect(text).not.toMatch(
    /secret|private|__sub-store|override|Unshared|prefix|\$info/,
  );
  expect(input).toEqual(before);
});

test.each(["mihomo", "mihomo-smart", "stash"] as const)(
  "%s keeps native provider settings separate from registry credentials",
  (target) => {
    const providers = {
      A: {
        type: "http",
        url: providerUrls.A,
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
  for (const url of ["https://private.test/source", providerUrls.B]) {
    const input = profile({ "proxy-providers": { A: { type: "http", url } } });
    expect(() => renderProfile(input, registry, origin)).toThrow(
      /proxy-providers\[0\].url.*Worker/,
    );
  }
});

test("Stash preserves include-all-providers without expanding use or injecting defaults", () => {
  const input = {
    "__sub-store": { id: "0123456789ABCDEFGHJP", target: "stash" as const },
    mode: "rule",
    __anchors: { smart: { type: "smart" } },
    "proxy-groups": [
      {
        name: "Select",
        type: "smart",
        "include-all-providers": true,
        "policy-priority": "US:1.2",
      },
    ],
    "proxy-providers": {
      B: {
        url: providerUrls.B,
        path: "./providers/B.yaml",
        interval: 86400,
      },
      A: {
        url: providerUrls.A,
        path: "./providers/A.yaml",
        interval: 86400,
      },
    },
    rules: ["MATCH,Select"],
  };
  const body = renderProfile(input, registry, origin);
  const result = YAML.parse(body) as Record<string, unknown>;
  expect(Object.keys(result)).toEqual([
    "mode",
    "proxy-groups",
    "proxy-providers",
    "rules",
  ]);
  expect(result).not.toHaveProperty("proxies");
  expect(result["proxy-groups"]).toEqual([
    {
      name: "Select",
      type: "smart",
      "include-all-providers": true,
      "policy-priority": "US:1.2",
    },
  ]);
  expect(result["proxy-providers"]).toEqual(input["proxy-providers"]);
});

test("bad references, duplicate names and cycles fail before upload", () => {
  const group = { type: "select", name: "Select" };
  for (const extra of [
    { "proxy-providers": { Unknown: { url: providerUrls.A } } },
    { "proxy-providers": { B: { url: providerUrls.B } } },
    {
      "proxy-providers": undefined,
      "proxy-groups": [{ ...group, "include-all-providers": true }],
    },
    { "proxy-groups": [{ ...group, "empty-fallback": "REJECT" }] },
    { "proxy-groups": [{ ...group, use: ["Unshared"] }] },
    { "proxy-groups": [{ ...group, proxies: ["A"] }] },
    { "proxy-groups": [{ ...group, proxies: ["Missing"] }] },
    { "proxy-groups": [{ ...group, proxies: ["Select"] }] },
    {
      "proxy-groups": [{ ...group, use: ["A"], "empty-fallback": "Missing" }],
    },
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

test("the profile schema rejects name lists, private provider definitions, old metadata and synthetic info groups", () => {
  expect(() => profile({ "proxy-providers": ["A", "B"] })).toThrow();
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
