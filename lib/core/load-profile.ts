import fs from "node:fs/promises";

import { parseSchema, parseYaml, withContext } from "@/lib/diagnostics";

import { PROFILE_SCHEMA } from "./profile";
import type { Profile } from "./profile";

/** Read one native profile, resolving YAML merge keys before validation. */
export async function loadProfile(file: string): Promise<Profile> {
  const text = await withContext("Failed to read the profile.", () =>
    fs.readFile(file, "utf-8"),
  );
  const input = parseYaml(text, { merge: true });
  parseSchema(PROFILE_SCHEMA, input, "the input profile");
  return input as Profile;
}
