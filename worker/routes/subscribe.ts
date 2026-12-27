import type { Context } from "hono";

import { PROFILE_TARGET_SCHEMA } from "@/lib/core/profile";
import { ID_SCHEMA } from "@/lib/core/provider";

export type WorkerContext = Context<{ Bindings: Env }>;
const filenames = new Set(
  PROFILE_TARGET_SCHEMA.options.map((target) => `${target}.yaml`),
);

export function subscriptionHeaders(filename: string): Headers {
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return new Headers({
    "Content-Disposition": `attachment; filename*=UTF-8''${encoded}`,
    "Profile-Update-Interval": "24",
    "Cache-Control": "no-store",
    "Content-Type": "application/yaml",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex",
  });
}

export async function serveSubscription(c: WorkerContext): Promise<Response> {
  const { id, filename } = c.req.param();
  if (!ID_SCHEMA.safeParse(id).success || !filename || !filenames.has(filename))
    return c.notFound();

  const body = await c.env.KV.get(`artifacts/${id}/${filename}`);
  if (body === null) return c.notFound();
  const marker = `#SUBSCRIBED ${new URL(c.req.url).origin}/subs/${id}/${filename}`;
  return new Response(`${marker}\n${body}`, {
    headers: subscriptionHeaders(filename),
  });
}
