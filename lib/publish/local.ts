import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import YAML from "yaml";
import { z } from "zod";

import { ID_SCHEMA, REGISTRY_SCHEMA } from "@/lib/core/provider";
import type { Registry } from "@/lib/core/provider";
import { SNAPSHOT_SCHEMA } from "@/lib/core/snapshot";
import type { Snapshot } from "@/lib/core/snapshot";
import { DiagnosticError, parseSchema, parseYaml } from "@/lib/diagnostics";

const localFile = z.strictObject({
  proxies: SNAPSHOT_SCHEMA.shape.proxies,
  "__sub-store": SNAPSHOT_SCHEMA.omit({ proxies: true }).extend({
    id: ID_SCHEMA,
    pending: z.boolean(),
  }),
});

/** Reject accidental collisions and unsafe paths before prompting for a URL. */
export async function readRegistry(root: string): Promise<Registry> {
  const yaml = await fs.readFile(
    path.join(root, "proxy-providers.yaml"),
    "utf8",
  );
  const registry = parseSchema(
    REGISTRY_SCHEMA,
    parseYaml(yaml, { merge: true }),
    "proxy-providers.yaml",
  )["proxy-providers"];
  const ids = new Set<string>();
  const paths = new Set<string>();
  for (const provider of Object.values(registry)) {
    const id = provider["__sub-store"].id;
    const file = path.normalize(provider.path);
    if (ids.has(id) || paths.has(file))
      throw new DiagnosticError("Provider IDs and paths must be unique.");
    if (file === "proxy-providers.yaml" || file.startsWith("profiles/"))
      throw new DiagnosticError(
        "Provider paths must be separate from the registry and profiles.",
      );
    ids.add(id);
    paths.add(file);
  }
  for (const file of paths) {
    let dir = root;
    for (const segment of path.dirname(file).split(path.sep)) {
      dir = path.join(dir, segment);
      try {
        await fs.mkdir(dir, { mode: 0o700 });
      } catch (error) {
        if (!(
          error instanceof Error &&
          "code" in error &&
          error.code === "EEXIST"
        ))
          throw error;
      }
      if (!(await fs.lstat(dir)).isDirectory())
        throw new DiagnosticError(
          "Provider directory is not a directory or is a symlink.",
        );
    }
    await fs.access(dir, constants.W_OK);
  }
  return registry;
}

export async function readLocal(
  file: string,
  id: string,
): Promise<{ snapshot: Snapshot; pending: boolean } | undefined> {
  let handle;
  try {
    handle = await fs.open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return undefined;
    throw error;
  }
  try {
    if (!(await handle.stat()).isFile())
      throw new DiagnosticError("Expected a regular snapshot file.");
    const data = parseSchema(
      localFile,
      parseYaml(await handle.readFile("utf8")),
      "the local snapshot",
    );
    const { id: savedId, pending, ...metadata } = data["__sub-store"];
    if (id !== savedId)
      throw new DiagnosticError("Snapshot belongs to a different provider ID.");
    return { snapshot: { proxies: data.proxies, ...metadata }, pending };
  } finally {
    await handle.close();
  }
}

/**
 * A single rename commits both nodes and usage. The source URL never goes on
 * disk.
 */
export async function writeLocal(
  file: string,
  id: string,
  snapshot: Snapshot,
  pending: boolean,
): Promise<void> {
  const { proxies, ...metadata } = snapshot;
  const yaml = YAML.stringify(
    { proxies, "__sub-store": { id, ...metadata, pending } },
    { aliasDuplicateObjects: false },
  );
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, yaml, { flag: "wx", mode: 0o600 });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}
