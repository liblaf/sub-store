import { expect, test } from "bun:test";

import { spawnSync, which } from "bun";
import YAML from "yaml";

import { PROFILE_SCHEMA } from "@/lib/core/profile";
import { renderProfile } from "@/lib/core/template";

import { validateWithMihomo } from "../validate";
import { MIHOMO_CONFIG_SCHEMA, MIHOMO_SMART_CONFIG_SCHEMA } from "./schema";

const nativeMihomo = which("mihomo");
const nativeSmartMihomo =
  nativeMihomo &&
  /smart/i.test(spawnSync([nativeMihomo, "-v"]).stdout.toString());

function renderSmartProfile(): string {
  const profile = PROFILE_SCHEMA.parse(
    YAML.parse(
      `
__sub-store:
  target: mihomo-smart
  id: 0123456789ABCDEFGHJK
mode: rule
dns:
  enable: false
lgbm-auto-update: false
lgbm-update-interval: 72
lgbm-url: https://example.invalid/model.bin
__smart: &smart
  type: smart
  url: https://example.invalid/generate_204
  interval: 300
  uselightgbm: false
  prefer-asn: true
  collectdata: true
  empty-fallback: REJECT
  __private: removed
proxy-providers:
  Example:
    type: http
    url: https://worker.test/proxy-providers/0123456789ABCDEFGHJM/mihomo.yaml
    path: ./Example.yaml
    interval: 86400
    proxy: DIRECT
proxy-groups:
  - <<: *smart
    name: Auto
    include-all-providers: true
    filter: US
  - <<: *smart
    name: Empty
    use: [Example]
    filter: Missing
  - name: PROXY
    type: select
    proxies: [Auto, Empty]
rules:
  - MATCH,PROXY
`,
      { merge: true },
    ),
  );
  return renderProfile(
    profile,
    {
      Example: {
        type: "file",
        path: "Example.yaml",
        "__sub-store": { id: "0123456789ABCDEFGHJM" },
      },
    },
    new URL("https://worker.test"),
  );
}

test("Smart profiles retain providers and preserve native Smart settings and YAML merges", () => {
  const config = MIHOMO_SMART_CONFIG_SCHEMA.parse(
    YAML.parse(renderSmartProfile()),
  );
  const smart = {
    type: "smart" as const,
    url: "https://example.invalid/generate_204",
    interval: 300,
    uselightgbm: false,
    "prefer-asn": true,
    collectdata: true,
    "empty-fallback": "REJECT",
  };
  expect(config["proxy-groups"]).toEqual([
    {
      ...smart,
      name: "Auto",
      "include-all-providers": true,
      filter: "US",
    },
    {
      ...smart,
      name: "Empty",
      use: ["Example"],
      filter: "Missing",
    },
    { name: "PROXY", type: "select", proxies: ["Auto", "Empty"] },
  ]);
  expect(config["lgbm-auto-update"]).toBe(false);
  expect(config["lgbm-update-interval"]).toBe(72);
  expect(config["lgbm-url"]).toBe("https://example.invalid/model.bin");
  expect(config).toHaveProperty("proxy-providers.Example.type", "http");
  expect(config).not.toHaveProperty("__sub-store");
  expect(config).not.toHaveProperty("__smart");
  expect(config.rules).toEqual(["MATCH,PROXY"]);
  expect(MIHOMO_CONFIG_SCHEMA.safeParse(config).success).toBe(false);
});

test.skipIf(!nativeSmartMihomo)(
  "a Smart-capable mihomo executable accepts an offline compiled Smart group",
  async () => {
    const body = renderProfile(
      PROFILE_SCHEMA.parse({
        "__sub-store": { id: "0123456789ABCDEFGHJK", target: "mihomo-smart" },
        dns: { enable: false },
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
      {},
      new URL("https://worker.test"),
    );
    await validateWithMihomo(body);
  },
);
