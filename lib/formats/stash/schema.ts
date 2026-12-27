import { z } from "zod";

export const STASH_PROXY_SCHEMA = z.looseObject({
  name: z.string(),
  type: z.string(),
  "auth-key": z.string().min(1).optional(),
  "auto-route-disabled": z.boolean().optional(),
});

export type StashProxy = z.infer<typeof STASH_PROXY_SCHEMA>;

export const STASH_PROXY_GROUP_SCHEMA = z.looseObject({
  name: z.string(),
  type: z.enum(["select", "url-test", "fallback", "load-balance", "smart"]),
  proxies: z.array(z.string()).optional(),
  "benchmark-url": z.string().optional(),
  lazy: z.boolean().optional(),
  icon: z.string().optional(),
});

export type StashProxyGroup = z.infer<typeof STASH_PROXY_GROUP_SCHEMA>;

export const STASH_CONFIG_SCHEMA = z.looseObject({
  proxies: z.array(STASH_PROXY_SCHEMA).optional(),
  "proxy-groups": z.array(STASH_PROXY_GROUP_SCHEMA).optional(),
  rules: z.array(z.string()).optional(),
});

export type StashConfig = z.infer<typeof STASH_CONFIG_SCHEMA>;
