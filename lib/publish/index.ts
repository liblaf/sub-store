import path from "node:path";

import { loadProfile } from "@/lib/core/load-profile";
import { providerNames } from "@/lib/core/profile";
import type { Registry } from "@/lib/core/provider";
import { MAX_UPLOAD_BYTES } from "@/lib/core/snapshot";
import { renderProfile } from "@/lib/core/template";
import { DiagnosticError, withContext } from "@/lib/diagnostics";
import { validateWithMihomo } from "@/lib/formats/validate";

import { discoverProfiles } from "./discover";

export type PublishOptions = {
  url: string;
  token: string;
};

export function publishOrigin(value: string): URL {
  const baseUrl = URL.parse(value);
  if (!baseUrl)
    throw new DiagnosticError(
      "Invalid publish.base-url. Expected an HTTPS origin.",
    );
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(baseUrl.hostname);
  if (
    baseUrl.protocol !== "https:" &&
    !(local && baseUrl.protocol === "http:")
  ) {
    throw new DiagnosticError(
      "publish.base-url must use HTTPS (HTTP is allowed for localhost).",
    );
  }
  if (
    baseUrl.username ||
    baseUrl.password ||
    baseUrl.pathname !== "/" ||
    baseUrl.search ||
    baseUrl.hash
  ) {
    throw new DiagnosticError(
      "publish.base-url must be an origin without credentials, a path, a query, or a fragment.",
    );
  }
  return baseUrl;
}

/**
 * Preflight the entire profile set before the first single-use URL is
 * requested.
 */
export async function prepareProfiles(
  root: string,
  registry: Registry,
  origin: URL,
) {
  const files = await discoverProfiles(path.join(root, "profiles"));
  const seen = new Set<string>();
  const profiles = [];
  for (const [index, file] of files.entries()) {
    const profile = await withContext(
      `Profile ${index + 1} could not be loaded.`,
      () => loadProfile(file),
    );
    const { id, target } = profile["__sub-store"];
    const key = `${id}/${target}`;
    if (seen.has(key))
      throw new DiagnosticError(
        `Profile ${index + 1} has a duplicate ID and target.`,
      );
    seen.add(key);
    const body = await withContext(
      `Profile ${index + 1} (${target}) is invalid.`,
      async () => {
        const rendered = renderProfile(profile, registry, origin);
        if (target !== "stash") await validateWithMihomo(rendered);
        return rendered;
      },
    );
    profiles.push({ id, target, body, names: providerNames(profile) });
  }
  return profiles;
}

export async function upload(
  settings: PublishOptions,
  endpoint: string,
  data: unknown,
): Promise<void> {
  const body = JSON.stringify(data);
  if (new TextEncoder().encode(body).length > MAX_UPLOAD_BYTES)
    throw new DiagnosticError("Upload exceeds 10 MiB.");
  const response = await fetch(new URL(endpoint, settings.url), {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${settings.token}`,
      "Content-Type": "application/json",
    },
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
    body,
  });
  await response.body?.cancel();
  if (response.status === 204) return;
  if (response.status === 401 || response.status === 403)
    throw new DiagnosticError(
      "Upload refused. Check publish.token against SUB_STORE_API_TOKEN.",
    );
  if (response.status === 409)
    throw new DiagnosticError(
      "No snapshot on the Worker. Supply an initial URL.",
    );
  throw new DiagnosticError(`Upload failed (HTTP ${response.status}).`);
}
