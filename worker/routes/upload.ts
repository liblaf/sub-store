import { ID_SCHEMA } from "@/lib/core/provider";
import { renderProxies } from "@/lib/core/snapshot";
import type { Snapshot } from "@/lib/core/snapshot";
import {
  ARTIFACT_UPLOAD_SCHEMA,
  PROVIDER_UPLOAD_SCHEMA,
} from "@/lib/publish/schema";

import type { WorkerContext } from "./subscribe";

export async function uploadProvider(c: WorkerContext): Promise<Response> {
  const { id } = c.req.param();
  if (!ID_SCHEMA.safeParse(id).success) return c.notFound();
  const parsed = PROVIDER_UPLOAD_SCHEMA.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!parsed.success || parsed.data.provider["__sub-store"].id !== id)
    return c.text("Invalid provider upload", 400);

  const { provider, snapshot } = parsed.data;
  const key = `snapshots/${id}`;
  const source = snapshot ?? (await c.env.KV.get<Snapshot>(key, "json"));
  if (!source && provider.type === "file")
    return c.text("Provider needs an initial snapshot", 409);
  if (source) {
    try {
      renderProxies(source, provider);
    } catch {
      return c.text("Invalid provider output", 400);
    }
  }
  if (snapshot) await c.env.KV.put(key, JSON.stringify(snapshot));
  await c.env.KV.put(`providers/${id}`, JSON.stringify(provider));
  return c.body(null, 204);
}

export async function uploadArtifacts(c: WorkerContext): Promise<Response> {
  const { id } = c.req.param();
  if (!ID_SCHEMA.safeParse(id).success) return c.notFound();
  const parsed = ARTIFACT_UPLOAD_SCHEMA.safeParse(
    await c.req.json().catch(() => null),
  );
  if (!parsed.success) return c.text("Invalid artifact upload", 400);

  for (const [format, body] of Object.entries(parsed.data))
    await c.env.KV.put(`artifacts/${id}/${format}.yaml`, body);
  return c.body(null, 204);
}
