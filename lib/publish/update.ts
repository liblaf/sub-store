import path from "node:path";

import type { Provider } from "@/lib/core/provider";
import { fetchSnapshot, renderProxies } from "@/lib/core/snapshot";
import type { Snapshot } from "@/lib/core/snapshot";
import { describeError, withContext } from "@/lib/diagnostics";

import { prepareProfiles, publishOrigin, upload } from "./index";
import type { PublishOptions } from "./index";
import { readLocal, readRegistry, writeLocal } from "./local";

export interface Interaction {
  askUrl: () => Promise<string>;
  retryUpload: () => Promise<boolean>;
  log: (message: string) => void;
  warn: (message: string) => void;
}

function remoteDefinition(provider: Provider): Provider {
  if (provider.type === "http") return provider;
  // File acquisition only runs locally, including its credentials and quota lookup.
  const {
    headers: _headers,
    "__sub-store": { bwcounter: _counter, ...metadata },
    ...options
  } = provider;
  return { ...options, "__sub-store": metadata };
}

export async function update(
  root: string,
  settings: PublishOptions,
  ui: Interaction,
) {
  const registry = await withContext("Failed to load providers.", () =>
    readRegistry(root),
  );
  const profiles = await prepareProfiles(
    root,
    registry,
    publishOrigin(settings.url),
  );
  const sources = await Promise.all(
    Object.entries(registry).map(async ([name, provider], index) => {
      const file = path.join(root, provider.path);
      const previous = await withContext(
        `Cannot read snapshot for provider ${index + 1}.`,
        () => readLocal(file, provider["__sub-store"].id),
      );
      return { name, provider, file, previous };
    }),
  );
  const summary = { updated: 0, skipped: 0, failed: 0, published: 0 };
  const unavailable = new Set<string>();

  for (const { name, provider, file, previous } of sources) {
    const { id } = provider["__sub-store"];
    ui.log(`${name} (${provider.type})`);
    if (previous) ui.log(`  Last fetched ${previous.snapshot.fetchedAt}`);
    let snapshot: Snapshot | undefined;
    let failed = false;
    if (previous?.pending) {
      if (await ui.retryUpload()) snapshot = previous.snapshot;
    } else {
      const url =
        provider.type === "file" ? (await ui.askUrl()).trim() : provider.url;
      if (url) {
        try {
          const fresh = await fetchSnapshot(provider, url);
          renderProxies(fresh, provider);
          await writeLocal(file, id, fresh, true);
          snapshot = fresh;
        } catch (error) {
          ui.warn(`  Update failed. ${describeError(error)}`);
          failed = true;
        }
      }
    }
    if (!snapshot && !failed)
      ui.warn("  Skipped. Keeping the previous snapshot.");
    if (snapshot?.usageStale)
      ui.warn("  Bandwidth counter unavailable. Usage omitted.");
    try {
      // A definition-only update can change overrides without renewing the snapshot.
      await upload(settings, `/api/proxy-providers/${id}`, {
        provider: remoteDefinition(provider),
        snapshot,
      });
    } catch (error) {
      ui.warn(`  ${describeError(error)}`);
      if (snapshot)
        ui.warn("  Saved locally. Run sub-store update to retry this upload.");
      unavailable.add(name);
      summary.failed++;
      continue;
    }
    if (snapshot) {
      await withContext("Uploaded, but could not clear the pending flag.", () =>
        writeLocal(file, id, snapshot, false),
      );
      ui.log(`  Uploaded ${snapshot.proxies.length} proxies.`);
      summary.updated++;
    } else if (failed) summary.failed++;
    else summary.skipped++;
  }

  for (const { id, target, body, names } of profiles) {
    if (names.some((name) => unavailable.has(name))) {
      ui.warn(
        `Keeping the previous ${target} profile because a provider is unavailable.`,
      );
      continue;
    }
    await upload(settings, `/api/profiles/${id}/artifacts`, { [target]: body });
    ui.log(`Published ${target}.yaml`);
    summary.published++;
  }
  return summary;
}
