import { describe, expect, test } from "bun:test";

import { compilePattern } from "./filter";
import { PROVIDER_SCHEMA } from "./provider";
import type { Provider } from "./provider";

const url = "https://example.invalid/subscription";

const metadata = { id: "0123456789ABCDEFGHJK" };
const source = { path: "./providers/Example.yaml", "__sub-store": metadata };
const http = { ...source, type: "http", url } as const;

describe("provider input schema", (): void => {
  test("accepts direct YAML URLs with omitted defaults", (): void => {
    expect(PROVIDER_SCHEMA.parse(http)).toEqual(http);
    expect(PROVIDER_SCHEMA.parse({ ...source, type: "file" })).toEqual({
      ...source,
      type: "file",
    });
    for (const path of [
      "/outside.yaml",
      "../outside.yaml",
      "./a/../../outside.yaml",
      "a\\b.yaml",
      "",
    ]) {
      expect(PROVIDER_SCHEMA.safeParse({ ...http, path }).success).toBe(false);
    }
    expect(PROVIDER_SCHEMA.safeParse({ ...source, type: "http" }).success).toBe(
      false,
    );
    expect(
      PROVIDER_SCHEMA.safeParse({ ...http, url: "file:///tmp/node.yaml" })
        .success,
    ).toBe(false);
  });

  test("accepts native provider filters, headers, and ordered name overrides", (): void => {
    const provider: Provider = {
      ...source,
      type: "http",
      url,
      headers: {
        "User-Agent": "mihomo",
        Accept: ["application/yaml", "text/yaml"],
      },
      filter: "(?i)united states",
      "exclude-filter": "expired",
      "exclude-type": "ss|vmess",
      override: {
        "additional-prefix": "[Example] ",
        "additional-suffix": " suffix",
        "proxy-name": [
          { pattern: "s(?<server>1|2)\\b", target: "s$<server> United States" },
        ],
      },
      "__sub-store": {
        "strip-common-affixes": true,
        bwcounter: "https://example.invalid/usage",
        ...metadata,
      },
    };
    expect(PROVIDER_SCHEMA.parse(provider)).toEqual(provider);
  });

  test("preserves explicit certificate verification overrides", (): void => {
    for (const skipCertVerify of [false, true]) {
      const provider = {
        ...http,
        override: { "skip-cert-verify": skipCertVerify },
      };
      expect(PROVIDER_SCHEMA.parse(provider)).toEqual(provider);
    }
    expect(PROVIDER_SCHEMA.parse({ ...http, override: {} })).toEqual({
      ...http,
      override: {},
    });
    for (const skipCertVerify of ["false", 0, null]) {
      expect(
        PROVIDER_SCHEMA.safeParse({
          ...http,
          override: { "skip-cert-verify": skipCertVerify },
        }).success,
      ).toBe(false);
    }
  });

  test("rejects unsupported or misplaced behavior options", (): void => {
    for (const options of [
      { name: "Example" },
      { mihomo: url },
      { mixed: url },
      { interval: 300 },
      { type: "file" },
      { bwcounter: url },
      { override: { udp: true } },
      { "__sub-store": { mixed: true } },
      { "__sub-store": { format: "unknown" } },
    ]) {
      expect(PROVIDER_SCHEMA.safeParse({ ...http, ...options }).success).toBe(
        false,
      );
    }
    expect(PROVIDER_SCHEMA.safeParse({}).success).toBe(false);
    expect(PROVIDER_SCHEMA.safeParse({ url: "not a URL" }).success).toBe(false);
  });

  test("rejects invalid regex without putting its text in validation messages", (): void => {
    for (const options of [
      { filter: "[secret" },
      { "exclude-filter": "[secret" },
      {
        override: {
          "proxy-name": [{ pattern: "[secret", target: "replacement" }],
        },
      },
    ]) {
      const result = PROVIDER_SCHEMA.safeParse({ ...http, ...options });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(
          result.error.issues.map(({ message }) => message).join(" "),
        ).toBe("Invalid regular expression");
      }
    }
    expect(() => compilePattern("[secret")).toThrow(
      "Invalid regular expression",
    );
  });

  test("compiles the supported leading case-insensitive modifier", (): void => {
    expect(compilePattern("(?i)united states").test("United States")).toBe(
      true,
    );
  });
});
