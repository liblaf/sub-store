import YAML from "yaml";

import { ID_SCHEMA } from "@/lib/core/provider";
import type { Provider } from "@/lib/core/provider";
import { fetchSnapshot, renderProxies } from "@/lib/core/snapshot";
import type { Snapshot } from "@/lib/core/snapshot";
import { usageToHeader } from "@/lib/core/usage";

import { subscriptionHeaders } from "./subscribe";
import type { WorkerContext } from "./subscribe";

export async function serveProvider(c: WorkerContext): Promise<Response> {
  const { id } = c.req.param();
  if (!ID_SCHEMA.safeParse(id).success) return c.notFound();
  const provider = await c.env.KV.get<Provider>(`providers/${id}`, "json");
  if (!provider) return c.notFound();

  const key = `snapshots/${id}`;
  let snapshot: Snapshot | null = null;
  let stale = false;
  let body: string | undefined;
  const render = (source: Snapshot) =>
    YAML.stringify(
      {
        proxies: renderProxies(source, provider),
      },
      { aliasDuplicateObjects: false },
    );
  if (provider.type === "http" && c.req.method !== "HEAD") {
    try {
      const fresh = await fetchSnapshot(provider);
      body = render(fresh);
      snapshot = fresh;
    } catch {
      stale = true;
    }
    if (snapshot) {
      // KV can throttle concurrent refreshes. Still serve the validated response.
      try {
        await c.env.KV.put(key, JSON.stringify(snapshot));
      } catch {
        console.warn("Unable to persist refreshed provider snapshot.");
      }
    }
  }
  if (!snapshot) {
    snapshot = await c.env.KV.get<Snapshot>(key, "json");
    if (!snapshot) return c.text("No usable provider snapshot", 503);
    body = render(snapshot);
  }

  const headers = subscriptionHeaders(provider.path.split("/").at(-1)!);
  headers.set(
    "Profile-Web-Page-Url",
    snapshot.profileWebPageUrl ??
      new URL(
        provider["__sub-store"]["web-page-url"] ??
          "https://github.com/liblaf/sub-store",
      ).href,
  );
  if (snapshot.userinfo !== undefined)
    headers.set("Subscription-Userinfo", usageToHeader(snapshot.userinfo));
  headers.set(
    "Date",
    snapshot.date ?? new Date(snapshot.fetchedAt).toUTCString(),
  );
  headers.set(
    "Sub-Store-Status",
    JSON.stringify({
      fetchedAt: snapshot.fetchedAt,
      resetDayOfMonth: snapshot.resetDayOfMonth,
      stale,
      usageStale: snapshot.usageStale ?? false,
    }),
  );
  return new Response(body, { headers });
}
