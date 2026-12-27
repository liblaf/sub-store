import { z } from "zod";

import { REGEX_PATTERN_SCHEMA } from "./filter";
import { ID_SCHEMA, NAME_SCHEMA } from "./provider";
import { PROXY_SCHEMA } from "./snapshot";

export const PROFILE_TARGET_SCHEMA = z.enum([
  "mihomo",
  "mihomo-smart",
  "stash",
]);
export type ProfileTarget = z.infer<typeof PROFILE_TARGET_SCHEMA>;

const group = z.looseObject({
  name: z.string().min(1),
  type: z.string().min(1),
  proxies: z.array(z.string().min(1)).default([]),
  use: z.array(NAME_SCHEMA).optional(),
  filter: REGEX_PATTERN_SCHEMA.optional(),
  "exclude-filter": REGEX_PATTERN_SCHEMA.optional(),
  "exclude-type": z.string().optional(),
  "include-all": z.boolean().optional(),
  "include-all-proxies": z.boolean().optional(),
  "include-all-providers": z.boolean().optional(),
  "empty-fallback": z.string().min(1).optional(),
});

export const PROFILE_SCHEMA = z.looseObject({
  "sub-store": z.never().optional(),
  "__sub-store": z.strictObject({
    id: ID_SCHEMA,
    target: PROFILE_TARGET_SCHEMA,
  }),
  proxies: z.array(PROXY_SCHEMA).default([]),
  "proxy-groups": z.array(group).default([]),
  "proxy-providers": z.array(NAME_SCHEMA).default([]),
  "rule-providers": z.record(z.string(), z.unknown()).optional(),
  rules: z.array(z.string()).optional(),
});
export type Profile = z.infer<typeof PROFILE_SCHEMA>;
