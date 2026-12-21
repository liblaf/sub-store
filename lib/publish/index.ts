import { loadProfile } from "@/lib/core/load-profile";
import type { Profile, ProfileTarget } from "@/lib/core/profile";
import { DiagnosticError, parseSchema, withContext } from "@/lib/diagnostics";
import { buildProfile } from "@/lib/formats/build";

import { discoverProfiles } from "./discover";
import type { ArtifactUpload } from "./schema";
import { ARTIFACT_UPLOAD_SCHEMA, MAX_UPLOAD_BYTES } from "./schema";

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

/** Build every profile before uploading any of its artifacts to the Worker. */
export async function publishProfiles(
  inputPath: string,
  options: PublishOptions,
): Promise<number> {
  const baseUrl = publishOrigin(options.url);
  if (!options.token.trim())
    throw new DiagnosticError("publish.token is required.");

  const files = await withContext("Profile discovery failed.", () =>
    discoverProfiles(inputPath),
  );
  const profiles: {
    profile: Profile;
    id: string;
    target: ProfileTarget;
    label: string;
  }[] = [];
  const pairs = new Map<string, number>();
  for (const [index, file] of files.entries()) {
    const label = `Profile ${index + 1} of ${files.length}`;
    const profile = await withContext(`${label} could not be loaded.`, () =>
      loadProfile(file),
    );
    const { id, target } = profile["__sub-store"] ?? {};
    if (!id || !target)
      throw new DiagnosticError(
        `${label} is incomplete. Publishing requires __sub-store.id and __sub-store.target.`,
      );
    const pair = `${id}/${target}`;
    const previous = pairs.get(pair);
    if (previous !== undefined)
      throw new DiagnosticError(
        `${label} duplicates the ID and target (${target}) of profile ${previous}.`,
      );
    pairs.set(pair, index + 1);
    profiles.push({ profile, id, target, label });
  }

  const artifacts = new Map<string, ArtifactUpload>();
  for (const { profile, id, target, label } of profiles) {
    const group = artifacts.get(id) ?? {};
    group[target] = await withContext(
      `${label} (${target}) failed to build.`,
      () => buildProfile(profile, target),
    );
    artifacts.set(id, group);
  }
  const uploads: { id: string; body: string; label: string }[] = [];
  for (const [id, group] of artifacts) {
    const label = `Upload ${uploads.length + 1} of ${artifacts.size} (${Object.keys(group).join(", ")})`;
    const body = JSON.stringify(
      parseSchema(ARTIFACT_UPLOAD_SCHEMA, group, label),
    );
    if (new TextEncoder().encode(body).byteLength > MAX_UPLOAD_BYTES) {
      throw new DiagnosticError(`${label} exceeds the 10 MiB upload limit.`);
    }
    uploads.push({ id, body, label });
  }

  for (const { id, body, label } of uploads) {
    const url = new URL(`/api/profiles/${id}/artifacts`, baseUrl);
    const status = await withContext(`${label} failed.`, async () => {
      const response = await fetch(url, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${options.token}`,
          "Content-Type": "application/json",
        },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(60_000),
      });
      await response.body?.cancel();
      return response.status;
    });
    if (status !== 204) {
      const hint =
        status === 401 || status === 403
          ? " Check publish.token against the Worker's SUB_STORE_API_TOKEN."
          : "";
      throw new DiagnosticError(`${label} failed (HTTP ${status}).${hint}`);
    }
  }
  return profiles.length;
}
