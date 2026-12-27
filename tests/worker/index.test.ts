import { expect, test } from "bun:test";

import app from "@/worker";

import { createEnv } from "./test-env";

const id = "00000000-0000-4000-8000-000000000000";
const { env } = createEnv({
  entries: { [`artifacts/${id}/stash.yaml`]: "proxy-groups: []\n" },
});

test("UUID subscriptions pin the marker to the actual origin and omit the query", async () => {
  const origin = "https://subscriptions.example.test:8443";
  const url = `${origin}/subs/${id}/stash.yaml`;
  const response = await app.request(
    `${url}?ignored=true`,
    {
      headers: {
        Forwarded: "host=forwarded.example.test;proto=http",
        "X-Forwarded-Host": "forwarded.example.test",
      },
    },
    env,
  );
  expect(response.status).toBe(200);
  expect(await response.text()).toBe(`#SUBSCRIBED ${url}\nproxy-groups: []\n`);
  expect(response.headers.get("Content-Type")).toBe("application/yaml");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
});

test("unknown, invalid and unsupported URLs return 404", async () => {
  for (const path of [
    `/subs/${id}/mihomo.yaml`,
    "/subs/not-a-profile-id/mihomo.yaml",
    `/subs/${id}/other.yaml`,
    `/subscribe/mihomo.yaml?id=${id}`,
    `/proxy-providers/${id}/mihomo.yaml`,
    `/proxy-providers/${id}/stash.yaml`,
    "/proxy-providers/invalid/mihomo.yaml",
  ])
    expect((await app.request(path, undefined, env)).status).toBe(404);
});
