import { z } from "zod";

import { DiagnosticError, parseSchema, parseYaml } from "@/lib/diagnostics";
import { prepareProviderProxies } from "@/lib/pipeline/provider";

import { HTTP_URL_SCHEMA, type Provider } from "./provider";
import { BWCOUNTER_SCHEMA, USERINFO_SCHEMA } from "./usage";

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const PROXY_SCHEMA = z.looseObject({
  name: z.string().min(1),
  type: z.string().min(1),
});
export type NativeProxy = z.infer<typeof PROXY_SCHEMA>;

const subscription = z.object({ proxies: z.array(PROXY_SCHEMA).min(1) });
// Uploaded and locally saved values must be safe to set as a single HTTP field.
const headerValue = z.string().regex(/^[\t\x20-\x7e\x80-\xff]*$/);
export const SNAPSHOT_SCHEMA = z.strictObject({
  ...subscription.shape,
  fetchedAt: z.iso.datetime(),
  date: z.string().refine(isHttpDate).optional(),
  profileWebPageUrl: headerValue.optional(),
  userinfo: z.union([headerValue, USERINFO_SCHEMA]).optional(),
  resetDayOfMonth: z.int().min(1).max(31).optional(),
  usageStale: z.boolean().optional(),
});

export type Snapshot = z.infer<typeof SNAPSHOT_SCHEMA>;

function isHttpDate(value: string): boolean {
  return (
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toUTCString() === value
  );
}

function requestHeaders(provider: Provider): Headers {
  const headers = new Headers({ "User-Agent": "clash.meta" });
  for (const [key, value] of Object.entries(provider.headers ?? {}))
    headers.set(key, Array.isArray(value) ? value.join(", ") : value);
  return headers;
}

/**
 * One GET only. Never use a URL as a cache key, log it, or forward client
 * headers.
 */
async function download(url: string, headers?: Headers) {
  const response = await fetch(url, {
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new DiagnosticError(`HTTP ${response.status}.`);
  }
  if (Number(response.headers.get("Content-Length")) > MAX_UPLOAD_BYTES) {
    await response.body?.cancel();
    throw new DiagnosticError("Upstream response exceeds 10 MiB.");
  }
  if (!response.body) throw new DiagnosticError("Empty upstream response.");
  // Limit streamed or decompressed content even without a Content-Length.
  let size = 0;
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  const stream: AsyncIterable<Uint8Array> = response.body;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > MAX_UPLOAD_BYTES)
      throw new DiagnosticError("Upstream response exceeds 10 MiB.");
    chunks.push(decoder.decode(chunk, { stream: true }));
  }
  chunks.push(decoder.decode());
  return { body: chunks.join(""), headers: response.headers };
}

/** Drop unrelated rules, profile settings and subscription URLs from the source. */
export async function fetchSnapshot(
  provider: Provider,
  ephemeralUrl?: string,
): Promise<Snapshot> {
  const url = provider.type === "http" ? provider.url : ephemeralUrl;
  if (!url || !HTTP_URL_SCHEMA.safeParse(url).success)
    throw new DiagnosticError("Expected an HTTP or HTTPS subscription URL.");
  const response = await download(url, requestHeaders(provider));
  const { proxies } = parseSchema(
    subscription,
    parseYaml(response.body, { merge: true }),
    "the subscription",
  );
  const date = response.headers.get("Date");
  const snapshot: Snapshot = {
    proxies,
    fetchedAt: new Date().toISOString(),
    date: date && isHttpDate(date) ? date : undefined,
    profileWebPageUrl:
      response.headers.get("Profile-Web-Page-Url") ?? undefined,
    userinfo: response.headers.get("Subscription-Userinfo") ?? undefined,
  };
  const counterUrl = provider["__sub-store"].bwcounter;
  if (snapshot.userinfo === undefined && counterUrl) {
    try {
      const counter = BWCOUNTER_SCHEMA.parse(
        JSON.parse((await download(counterUrl)).body),
      );
      snapshot.userinfo = {
        download: counter.bw_counter_b,
        total: counter.monthly_bw_limit_b,
      };
      snapshot.resetDayOfMonth = counter.bw_reset_day_of_month;
    } catch {
      // A failed quota lookup must not discard a single-use subscription.
      snapshot.usageStale = true;
    }
  }
  return snapshot;
}

/** A failed transform must never displace the previous usable snapshot. */
export function renderProxies(
  snapshot: Snapshot,
  provider: Provider,
): NativeProxy[] {
  const proxies = prepareProviderProxies(snapshot.proxies, provider);
  if (!proxies.length) throw new DiagnosticError("No proxies after filtering.");
  const names = new Set(proxies.map((p) => p.name));
  if (names.has("") || names.size !== proxies.length)
    throw new DiagnosticError("Empty or duplicate proxy names after override.");
  return proxies;
}
