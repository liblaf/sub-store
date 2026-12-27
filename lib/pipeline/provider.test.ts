import { describe, expect, test } from "bun:test";

import type { ProviderOptions } from "../core/provider";
import type { NativeProxy } from "../core/snapshot";
import { prepareProviderProxies } from "./provider";

const base: ProviderOptions = {};

describe("prepareProviderProxies", () => {
  test("applies true and false overrides while retaining native protocol settings", () => {
    const upstream = {
      name: "TLS Proxy",
      type: "trojan",
      tls: true,
      server: "example.invalid",
      port: 443,
      sni: "tls.example.invalid",
      "skip-cert-verify": true,
      fingerprint: "certificate-fingerprint",
      "client-fingerprint": "chrome",
      alpn: ["h2"],
      "ca-str": "certificate-authority",
    };
    for (const skipCertVerify of [false, true]) {
      const result = prepareProviderProxies([upstream], {
        ...base,
        override: { "skip-cert-verify": skipCertVerify },
      });
      expect(result[0]!).toEqual({
        ...upstream,
        "skip-cert-verify": skipCertVerify,
      });
    }
  });

  test("preserves upstream verification choices when the override is omitted", () => {
    const upstream: NativeProxy[] = [
      { name: "Enabled", type: "trojan", "skip-cert-verify": false },
      { name: "Skipped", type: "vmess", "skip-cert-verify": true },
      { name: "Default", type: "ss" },
    ];
    expect(prepareProviderProxies(upstream, base)).toEqual(upstream);
  });

  test("keeps shared fetched records unchanged across provider and profile overrides", () => {
    const proxies: NativeProxy[] = [
      { name: "Relay", type: "trojan", "skip-cert-verify": true },
      { name: "Exit", type: "trojan", "dialer-proxy": "Relay" },
    ];
    const original = structuredClone(proxies);
    for (const proxy of proxies) {
      Object.freeze(proxy);
    }
    const first = prepareProviderProxies(proxies, {
      ...base,
      override: { "additional-prefix": "First ", "skip-cert-verify": false },
    });
    const second = prepareProviderProxies(proxies, {
      ...base,
      override: { "additional-prefix": "Second ", "skip-cert-verify": true },
    });
    const unmodified = prepareProviderProxies(proxies, base);

    expect(first.map(({ name }) => name)).toEqual([
      "First Relay",
      "First Exit",
    ]);
    expect(first[1]!["dialer-proxy"]).toBe("First Relay");
    expect(first.every((proxy) => proxy["skip-cert-verify"] === false)).toBe(
      true,
    );
    expect(second.map(({ name }) => name)).toEqual([
      "Second Relay",
      "Second Exit",
    ]);
    expect(second[1]!["dialer-proxy"]).toBe("Second Relay");
    expect(second.every((proxy) => proxy["skip-cert-verify"] === true)).toBe(
      true,
    );
    expect(unmodified).toEqual(original);
    expect(proxies).toEqual(original);
    expect(first[0]).not.toBe(proxies[0]);
  });

  test("strips and renames the complete provider before dialer rewriting and filtering", () => {
    const result = prepareProviderProxies(
      [
        { name: "pre alpha1 end", type: "trojan" },
        {
          name: "pre beta2 end",
          type: "trojan",
          "dialer-proxy": "pre alpha1 end",
        },
        { name: "pre Dropped end", type: "trojan" },
        { name: "pre Excluded end", type: "ss" },
      ],
      {
        ...base,
        "__sub-store": { "strip-common-affixes": true },
        override: {
          "proxy-name": [
            { pattern: "^alpha(?<number>1)$", target: "Relay$<number>" },
            { pattern: "^Relay1$", target: "Gateway" },
            { pattern: "^beta2$", target: "Exit" },
          ],
          "additional-prefix": "[Demo] ",
          "additional-suffix": "!",
        },
        filter: "(?i)^\\[demo\\] .*\\!$",
        "exclude-filter": "(?i)dropped",
        "exclude-type": "Ss|VMESS",
      },
    );
    expect(result.map(({ name }) => name)).toEqual([
      "[Demo] Gateway!",
      "[Demo] Exit!",
    ]);
    expect(result[1]!["dialer-proxy"]).toBe("[Demo] Gateway!");
  });

  test("rewrites only provider-local dialers and keeps references to filtered proxies visible", () => {
    const result = prepareProviderProxies(
      [
        { name: "Relay", type: "direct" },
        { name: "Exit", type: "trojan", "dialer-proxy": "Relay" },
        {
          name: "External",
          type: "trojan",
          "dialer-proxy": "Static Group",
        },
      ],
      {
        ...base,
        override: { "additional-prefix": "Demo " },
        "exclude-filter": "Relay$",
      },
    );
    expect(result.map(({ name }) => name)).toEqual([
      "Demo Exit",
      "Demo External",
    ]);
    expect(result[0]!["dialer-proxy"]).toBe("Demo Relay");
    expect(result[1]!["dialer-proxy"]).toBe("Static Group");
  });
});
