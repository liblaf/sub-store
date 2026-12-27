import { z } from "zod";

import { PROFILE_TARGET_SCHEMA } from "@/lib/core/profile";
import { PROVIDER_SCHEMA } from "@/lib/core/provider";
import { SNAPSHOT_SCHEMA } from "@/lib/core/snapshot";

export const PROVIDER_UPLOAD_SCHEMA = z.strictObject({
  provider: PROVIDER_SCHEMA,
  snapshot: SNAPSHOT_SCHEMA.optional(),
});

export const ARTIFACT_UPLOAD_SCHEMA = z
  .partialRecord(
    PROFILE_TARGET_SCHEMA,
    z.string().refine((value) => value.trim().length > 0),
  )
  .refine((value) => Object.keys(value).length > 0);
