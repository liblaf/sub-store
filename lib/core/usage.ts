import { partial } from "filesize";

import { DiagnosticError } from "@/lib/diagnostics";

import { fetcher, isStaleResponse } from "../utils";

export type Bwcounter = {
  monthly_bw_limit_b: number;
  bw_counter_b: number;
  bw_reset_day_of_month: number;
};

/** Usage fields defined by the Subscription-Userinfo response header. */
export type SubscriptionUserinfo = {
  upload?: number;
  download?: number;
  total?: number;
  expire?: number;
};

/** Monthly quota state returned by a bwcounter endpoint. */
export type BwcounterUsage = {
  source: "bwcounter";
  used: number;
  total: number;
  resetDay: number;
  stale?: boolean;
};

export type Usage = SubscriptionUserinfo | BwcounterUsage;

export async function usageFromBwcounter(
  url?: string | null,
): Promise<BwcounterUsage | undefined> {
  if (!url) return undefined;
  const response = await fetcher.fetch(url, undefined, parseBwcounter);
  const bwcounter = await parseBwcounter(response);
  return {
    source: "bwcounter",
    used: bwcounter.bw_counter_b,
    total: bwcounter.monthly_bw_limit_b,
    resetDay: bwcounter.bw_reset_day_of_month,
    ...(isStaleResponse(response) ? { stale: true } : {}),
  };
}

export function usageFromHeader(
  header?: string | null,
): SubscriptionUserinfo | undefined {
  if (!header) return undefined;
  const usage: SubscriptionUserinfo = {};
  const keys = new Set<keyof SubscriptionUserinfo>([
    "upload",
    "download",
    "total",
    "expire",
  ]);
  for (const part of header.split(";")) {
    const [rawKey, rawValue, ...rest] = part.split("=");
    const key = rawKey?.trim() as keyof SubscriptionUserinfo | undefined;
    const value = rawValue?.trim();
    if (!key || !keys.has(key) || !value || rest.length > 0) continue;
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) continue;
    usage[key] = number;
  }
  return Object.keys(usage).length > 0 ? usage : undefined;
}

export function toSubscriptionUserinfo(
  usage?: Usage | null,
): SubscriptionUserinfo | undefined {
  if (!usage) return undefined;
  if (isBwcounterUsage(usage)) {
    return { upload: 0, download: usage.used, total: usage.total };
  }
  return usage;
}

export function usageToHeader(usage?: Usage | null): string {
  const userinfo = toSubscriptionUserinfo(usage);
  if (!userinfo) return "";
  return (["upload", "download", "total", "expire"] as const)
    .flatMap((key: keyof SubscriptionUserinfo): string[] =>
      userinfo[key] === undefined ? [] : [`${key}=${userinfo[key]}`],
    )
    .join("; ");
}

export function infoProxyNames(
  providerName: string,
  date: Date,
  usage?: Usage | null,
  stale = false,
): string[] {
  const names: string[] = [];
  let exhausted = false;
  if (isBwcounterUsage(usage)) {
    exhausted = usage.total > 0 && usage.used >= usage.total;
    names.push(quotaToDisplay(usage.used, usage.total));
    names.push(`🔁 ${usage.resetDay}`);
  } else if (usage) {
    if (
      usage.upload !== undefined &&
      usage.download !== undefined &&
      usage.total !== undefined &&
      usage.total > 0
    ) {
      exhausted = usage.upload + usage.download >= usage.total;
      names.push(quotaToDisplay(usage.upload + usage.download, usage.total));
    }
    if (usage.expire !== undefined && usage.expire > 0) {
      const expire: Date = new Date(usage.expire * 1000);
      names.push(`⌛ ${formatDate(expire)}`);
    }
  }
  names.push(`📥 ${formatDate(date)}`);
  const status = `${exhausted ? "🔴 " : ""}${stale ? "⚠️ " : ""}`;
  return names.map(
    (name: string): string => `[${providerName}] ${status}${name}`,
  );
}

function quotaToDisplay(used: number, total: number): string {
  const filesize = partial({ precision: 3 });
  const remaining: number = total - used;
  const percentage: number = (remaining / total) * 100;
  return `📊 ${filesize(remaining)} / ${filesize(total)} (${percentage.toFixed(0)}%)`;
}

function formatDate(date: Date): string {
  return date.toLocaleDateString("en-CA");
}

function isBwcounterUsage(usage?: Usage | null): usage is BwcounterUsage {
  return !!usage && "source" in usage && usage.source === "bwcounter";
}

function isBwcounter(value: unknown): value is Bwcounter {
  if (!value || typeof value !== "object") return false;
  const { monthly_bw_limit_b, bw_counter_b, bw_reset_day_of_month } =
    value as Bwcounter;
  return (
    Number.isFinite(monthly_bw_limit_b) &&
    monthly_bw_limit_b > 0 &&
    Number.isFinite(bw_counter_b) &&
    bw_counter_b >= 0 &&
    Number.isInteger(bw_reset_day_of_month) &&
    bw_reset_day_of_month >= 1 &&
    bw_reset_day_of_month <= 31
  );
}

async function parseBwcounter(response: Response): Promise<Bwcounter> {
  let data: unknown;
  try {
    data = await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new DiagnosticError("Expected a JSON response from bwcounter.");
  }
  if (!isBwcounter(data))
    throw new DiagnosticError("Invalid bwcounter quota, usage or reset day.");
  return data;
}
