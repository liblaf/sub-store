import type { Context } from "hono";

import { PROFILE_ID_SCHEMA, PROFILE_TARGET_SCHEMA } from "@/lib/core/profile";

type Metadata = {
  headers?: Record<string, string>;
};

const ARTIFACT_FILENAMES = new Set(
  PROFILE_TARGET_SCHEMA.options.map((target) => `${target}.yaml`),
);
const DEFAULT_UPDATE_INTERVAL = "24";
const DEFAULT_WEB_PAGE_URL = "https://github.com/liblaf/sub-store";

export async function serveSubscription(
  c: Context<{ Bindings: Env }>,
): Promise<Response> {
  const { id, filename } = c.req.param();
  if (
    !id ||
    !filename ||
    !PROFILE_ID_SCHEMA.safeParse(id).success ||
    !ARTIFACT_FILENAMES.has(filename)
  ) {
    return c.notFound();
  }

  const result: KVNamespaceGetWithMetadataResult<string, Metadata> =
    await c.env.KV.getWithMetadata(`artifacts/${id}/${filename}`);
  if (result.value === null) return c.notFound();

  const headers = new Headers(result.metadata?.headers);
  if (!headers.has("Content-Disposition")) {
    headers.set(
      "Content-Disposition",
      `attachment; filename*=UTF-8''${filename}`,
    );
  }
  if (!headers.has("Profile-Update-Interval")) {
    headers.set("Profile-Update-Interval", DEFAULT_UPDATE_INTERVAL);
  }
  if (!headers.has("Profile-Web-Page-Url")) {
    headers.set("Profile-Web-Page-Url", DEFAULT_WEB_PAGE_URL);
  }
  headers.set("Cache-Control", "no-store");
  headers.set("Content-Type", "application/yaml");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Robots-Tag", "noindex");
  const marker = `#SUBSCRIBED ${new URL(c.req.url).origin}/subs/${id}/${filename}`;
  return new Response(`${marker}\n${result.value}`, { headers });
}
