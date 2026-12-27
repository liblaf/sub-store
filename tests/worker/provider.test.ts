import { afterEach, expect, mock, spyOn, test } from "bun:test";

import YAML from "yaml";

import { SNAPSHOT_SCHEMA } from "@/lib/core/snapshot";
import app from "@/worker";

import { createEnv } from "./test-env";

const id = "00000000-0000-4000-8000-000000000000";
const token = "private-admin-token";
const file = {
  type: "file",
  path: "./proxy-providers/本地 A'(1).yaml",
  "__sub-store": { id },
  override: { "additional-prefix": "[Demo] " },
};
const remote = {
  ...file,
  type: "http",
  url: "https://upstream.test/private",
  headers: {
    "User-Agent": "custom-client",
    Accept: ["application/yaml", "text/yaml"],
  },
  "__sub-store": {
    ...file["__sub-store"],
    bwcounter: "https://upstream.test/quota",
  },
};
const snapshot = {
  proxies: [{ name: "Old", type: "direct" }],
  fetchedAt: "2026-01-02T03:04:05.000Z",
  userinfo: { upload: 0, download: 1, total: 2 },
};
const getPath = `/proxy-providers/${id}/mihomo.yaml`;
const key = `snapshots/${id}`;
const upstream =
  "proxies: [{name: New, type: direct}]\nrules: ['MATCH,REJECT']\n";
const date = "Wed, 01 Jan 2020 00:00:00 GMT";
const webPage = "https://Account.Example.test:443?lang=zh%2fCN";
const userinfo = "total=9007199254740993;  plan=beta; download=00012; upload=1";

function put(env: Env, body: unknown, auth = token) {
  return app.request(
    `/api/proxy-providers/${id}`,
    {
      method: "PUT",
      headers: { Authorization: `Bearer ${auth}` },
      body: JSON.stringify(body),
    },
    env,
  );
}
afterEach(() => {
  mock.restore();
});

test("provider upload authenticates early and rejects malformed or mismatched data", async () => {
  const { env, writes } = createEnv({ token });
  expect((await put(env, { provider: file, snapshot }, "wrong")).status).toBe(
    401,
  );
  expect((await put(env, { provider: file })).status).toBe(409);
  for (const data of [
    { provider: { ...file, url: "https://secret.example" }, snapshot },
    {
      provider: { ...file, "__sub-store": { id: crypto.randomUUID() } },
      snapshot,
    },
    { provider: file, snapshot: { ...snapshot, proxies: [] } },
    { provider: file, snapshot: { ...snapshot, date: "invalid date" } },
    {
      provider: file,
      snapshot: {
        ...snapshot,
        profileWebPageUrl: "https://example.test\r\nX-Test: 1",
      },
    },
    {
      provider: file,
      snapshot: { ...snapshot, userinfo: "total=1\nX-Test: 1" },
    },
    { provider: file, snapshot: { ...snapshot, ephemeralUrl: "private" } },
    { provider: { ...file, filter: "never" }, snapshot },
  ])
    expect((await put(env, data)).status).toBe(400);
  expect(writes).toEqual([]);
});

test("file uses stored raw nodes, changing the override never requires an upstream request", async () => {
  const { env, entries } = createEnv({ token });
  const request = spyOn(globalThis, "fetch").mockRejectedValue(
    new Error("no network"),
  );
  expect((await put(env, { provider: file, snapshot })).status).toBe(204);
  const response = await app.request(getPath, undefined, env);
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Disposition")).toBe(
    "attachment; filename*=UTF-8''%E6%9C%AC%E5%9C%B0%20A%27%281%29.yaml",
  );
  expect(response.headers.get("Profile-Update-Interval")).toBe("24");
  expect(response.headers.has("Profile-Web-Page-Url")).toBe(false);
  expect(response.headers.get("Date")).toBe(
    new Date(snapshot.fetchedAt).toUTCString(),
  );
  expect(response.headers.get("Subscription-Userinfo")).toBe(
    "upload=0; download=1; total=2",
  );
  expect(YAML.parse(await response.text())).toEqual({
    proxies: [{ name: "[Demo] Old", type: "direct" }],
  });
  const before = entries.get(key);
  expect(
    (
      await put(env, {
        provider: { ...file, override: { "additional-prefix": "B " } },
      })
    ).status,
  ).toBe(204);
  expect(entries.get(key)).toBe(before);
  const body = await (await app.request(getPath, undefined, env)).text();
  expect(YAML.parse(body)).toHaveProperty("proxies.0.name", "B Old");
  expect(request).not.toHaveBeenCalled();
});

test("HTTP preserves both upstream headers on GET, HEAD and fallback", async () => {
  const { env, entries } = createEnv({ token });
  await put(env, { provider: remote, snapshot });
  const request = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      new Response(upstream, {
        headers: {
          Date: date,
          "profile-web-page-url": webPage,
          "subscription-userinfo": userinfo,
          "Set-Cookie": "secret",
        },
      }),
    )
    .mockResolvedValueOnce(new Response("proxies: []"))
    .mockResolvedValueOnce(new Response("<html>login</html>"))
    .mockResolvedValueOnce(new Response("private reason", { status: 403 }))
    .mockRejectedValueOnce(new Error("private URL"));
  const result = await app.request(
    getPath,
    { headers: { Authorization: "do-not-forward" } },
    env,
  );
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]![0]).toBe(remote.url);
  expect(request.mock.calls[0]![1]?.redirect).toBe("manual");
  const sent = request.mock.calls[0]![1]!.headers as Headers;
  expect(sent.get("User-Agent")).toBe("custom-client");
  expect(sent.get("Accept")).toBe("application/yaml, text/yaml");
  expect(sent.has("Authorization")).toBe(false);
  expect(result.headers.has("Set-Cookie")).toBe(false);
  expect(result.headers.get("Date")).toBe(date);
  expect(result.headers.get("Profile-Web-Page-Url")).toBe(webPage);
  expect(result.headers.get("Subscription-Userinfo")).toBe(userinfo);
  const head = await app.request(getPath, { method: "HEAD" }, env);
  expect(head.headers.get("Profile-Web-Page-Url")).toBe(webPage);
  expect(head.headers.get("Subscription-Userinfo")).toBe(userinfo);
  const body = await result.text();
  expect(YAML.parse(body)).toEqual({
    proxies: [{ name: "[Demo] New", type: "direct" }],
  });
  const fresh = entries.get(key)!;
  const saved = SNAPSHOT_SCHEMA.parse(JSON.parse(fresh));
  expect(saved.proxies[0]!.name).toBe("New");
  for (let i = 0; i < 4; i++) {
    const response = await app.request(getPath, undefined, env);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(body);
    expect(response.headers.get("Date")).toBe(date);
    expect(response.headers.get("Profile-Web-Page-Url")).toBe(webPage);
    expect(response.headers.get("Subscription-Userinfo")).toBe(userinfo);
    expect(JSON.parse(response.headers.get("Sub-Store-Status")!)).toMatchObject(
      { stale: true, fetchedAt: saved.fetchedAt },
    );
    expect(entries.get(key)).toBe(fresh);
  }
  expect(request).toHaveBeenCalledTimes(5);
});

test("a refresh without a homepage clears it for GET, HEAD and fallback", async () => {
  const { env } = createEnv({ token });
  await put(env, {
    provider: remote,
    snapshot: { ...snapshot, profileWebPageUrl: webPage },
  });
  const request = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      new Response(upstream, {
        headers: { "Subscription-Userinfo": userinfo },
      }),
    )
    .mockRejectedValueOnce(new Error("offline"));
  for (const method of ["GET", "HEAD", "GET"]) {
    const response = await app.request(getPath, { method }, env);
    expect(response.status).toBe(200);
    expect(response.headers.has("Profile-Web-Page-Url")).toBe(false);
    expect(response.headers.get("Subscription-Userinfo")).toBe(userinfo);
  }
  expect(request).toHaveBeenCalledTimes(2);
});

test.each(["ignored=1; total=NaN", "vendor-quota=unlimited", ""])(
  "a present Subscription-Userinfo header (%s) takes precedence over bwcounter",
  async (value) => {
    const { env } = createEnv({ token });
    await put(env, { provider: remote });
    const request = spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(upstream, { headers: { "Subscription-Userinfo": value } }),
    );
    const response = await app.request(getPath, undefined, env);
    expect(response.headers.get("Subscription-Userinfo")).toBe(value);
    expect(request).toHaveBeenCalledTimes(1);
  },
);

test("bwcounter supplies only download and total, keeping its monthly reset separate", async () => {
  const { env } = createEnv({ token });
  expect((await put(env, { provider: remote })).status).toBe(204);
  const request = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      new Response(upstream, {
        headers: {
          Date: "bad",
          "Profile-Web-Page-Url": webPage,
        },
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        bw_counter_b: 50,
        monthly_bw_limit_b: 200,
        bw_reset_day_of_month: 15,
      }),
    );
  const response = await app.request(getPath, undefined, env);
  expect(response.status).toBe(200);
  expect(request.mock.calls[1]![0]).toBe(remote["__sub-store"].bwcounter);
  expect(response.headers.get("Profile-Web-Page-Url")).toBe(webPage);
  expect(response.headers.get("Subscription-Userinfo")).toBe(
    "download=50; total=200",
  );
  const status = JSON.parse(response.headers.get("Sub-Store-Status")!) as {
    fetchedAt: string;
  };
  expect(status).toMatchObject({
    resetDayOfMonth: 15,
    stale: false,
    usageStale: false,
  });
  expect(response.headers.get("Date")).toBe(
    new Date(status.fetchedAt).toUTCString(),
  );
  const head = await app.request(getPath, { method: "HEAD" }, env);
  expect(head.headers.get("Subscription-Userinfo")).toBe(
    "download=50; total=200",
  );
  expect(await head.text()).toBe("");
  expect(request).toHaveBeenCalledTimes(2);
});

test("failed quota lookup does not destroy a successfully fetched subscription", async () => {
  const { env } = createEnv({ token });
  await put(env, { provider: remote });
  spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(upstream))
    .mockResolvedValueOnce(Response.json({ bw_counter_b: -1 }));
  const response = await app.request(getPath, undefined, env);
  expect(response.status).toBe(200);
  expect(response.headers.has("Subscription-Userinfo")).toBe(false);
  expect(JSON.parse(response.headers.get("Sub-Store-Status")!)).toHaveProperty(
    "usageStale",
    true,
  );
});

test("an upstream failure without a snapshot returns a sanitized 503", async () => {
  const { env } = createEnv({ token });
  await put(env, { provider: remote });
  spyOn(globalThis, "fetch").mockRejectedValue(new Error(remote.url));
  const response = await app.request(getPath, undefined, env);
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain(remote.url);
});

test("redirects, excessive payloads and duplicate names never overwrite a usable snapshot", async () => {
  const { env, entries } = createEnv({ token });
  await put(env, { provider: remote, snapshot });
  const before = entries.get(key);
  const oversized = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(10 * 1024 * 1024));
      controller.enqueue(new Uint8Array(1));
      controller.close();
    },
  });
  const requests = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: "https://redirect.test/" },
      }),
    )
    .mockResolvedValueOnce(new Response(oversized))
    .mockResolvedValueOnce(
      new Response(
        "proxies: [{name: A, type: direct}, {name: A, type: direct}]",
        { headers: { "Subscription-Userinfo": "total=10" } },
      ),
    );
  for (let i = 0; i < 3; i++) {
    const response = await app.request(getPath, undefined, env);
    expect(response.status).toBe(200);
    expect(
      JSON.parse(response.headers.get("Sub-Store-Status")!),
    ).toHaveProperty("stale", true);
    expect(entries.get(key)).toBe(before);
  }
  expect(requests).toHaveBeenCalledTimes(3);
});

test("split UTF-8 characters survive a streamed provider response", async () => {
  const { env } = createEnv({ token });
  await put(env, { provider: remote });
  const data = new TextEncoder().encode(
    "proxies: [{name: 线路, type: direct}]",
  );
  const at = data.indexOf(0xe7) + 1;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data.slice(0, at));
      controller.enqueue(data.slice(at));
      controller.close();
    },
  });
  spyOn(globalThis, "fetch").mockResolvedValueOnce(
    new Response(stream, { headers: { "Subscription-Userinfo": "total=4" } }),
  );
  const response = await app.request(getPath, undefined, env);
  expect(YAML.parse(await response.text())).toHaveProperty(
    "proxies.0.name",
    "[Demo] 线路",
  );
});
