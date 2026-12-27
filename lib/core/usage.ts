import { z } from "zod";

export const USERINFO_SCHEMA = z.strictObject({
  upload: z.number().nonnegative().optional(),
  download: z.number().nonnegative().optional(),
  total: z.number().nonnegative().optional(),
  expire: z.number().nonnegative().optional(),
});
export type SubscriptionUserinfo = z.infer<typeof USERINFO_SCHEMA>;

export const BWCOUNTER_SCHEMA = z.object({
  bw_counter_b: z.number().nonnegative(),
  monthly_bw_limit_b: z.number().positive(),
  bw_reset_day_of_month: z.int().min(1).max(31),
});

export function usageToHeader(usage: string | SubscriptionUserinfo): string {
  if (typeof usage === "string") return usage;
  return (["upload", "download", "total", "expire"] as const)
    .flatMap((key) =>
      usage[key] === undefined ? [] : [`${key}=${usage[key]}`],
    )
    .join("; ");
}
