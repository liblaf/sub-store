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

export function usageFromHeader(
  header: string | null,
): SubscriptionUserinfo | undefined {
  if (!header) return undefined;
  const usage: SubscriptionUserinfo = {};
  for (const part of header.split(";")) {
    const [key, value, ...rest] = part.trim().split(/\s*=\s*/);
    if (
      !key ||
      !Object.hasOwn(USERINFO_SCHEMA.shape, key) ||
      !value ||
      rest.length
    )
      continue;
    const amount = Number(value);
    if (Number.isFinite(amount) && amount >= 0)
      usage[key as keyof SubscriptionUserinfo] = amount;
  }
  return Object.keys(usage).length ? usage : undefined;
}

export function usageToHeader(usage: SubscriptionUserinfo): string {
  return (["upload", "download", "total", "expire"] as const)
    .flatMap((key) =>
      usage[key] === undefined ? [] : [`${key}=${usage[key]}`],
    )
    .join("; ");
}
