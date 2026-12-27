import YAML from "yaml";

import { DiagnosticError, parseSchema } from "@/lib/diagnostics";
import {
  MIHOMO_CONFIG_SCHEMA,
  MIHOMO_SMART_CONFIG_SCHEMA,
} from "@/lib/formats/mihomo/schema";
import { STASH_CONFIG_SCHEMA } from "@/lib/formats/stash/schema";

import type { Profile } from "./profile";
import type { Registry } from "./provider";
import type { NativeProxy } from "./snapshot";

type NativeConfig = Pick<
  Profile,
  "proxies" | "proxy-groups" | "rules" | "rule-providers"
>;

const schemas = {
  mihomo: MIHOMO_CONFIG_SCHEMA,
  "mihomo-smart": MIHOMO_SMART_CONFIG_SCHEMA,
  stash: STASH_CONFIG_SCHEMA,
};

const BUILTIN_TARGETS = new Set([
  "COMPATIBLE",
  "DIRECT",
  "GLOBAL",
  "PASS",
  "PASS-RULE",
  "REJECT",
  "REJECT-DROP",
]);
const RULE_TRAILING_OPTIONS = new Set(["no-resolve", "no-track", "src"]);

/**
 * Validate a native profile against the provider registry and strip private
 * `__*` keys without rewriting client settings.
 */
export function renderProfile(
  profile: Profile,
  registry: Registry,
  origin: URL,
): string {
  const providers = profile["proxy-providers"] ?? {};
  const names = Object.keys(providers);
  const proxies = profile.proxies ?? [];
  const groups = profile["proxy-groups"] ?? [];
  const { target } = profile["__sub-store"];
  const targets = collectTargets(proxies, groups);

  for (const [index, [name, native]] of Object.entries(providers).entries()) {
    if (!Object.hasOwn(registry, name))
      throw new DiagnosticError(
        `Unknown proxy-providers[${index}] in this profile.`,
      );
    if (targets.has(name))
      throw new DiagnosticError(
        `Duplicate proxy or provider name at proxy-providers[${index}].`,
      );
    targets.add(name);
    const id = registry[name]!["__sub-store"].id;
    const url = new URL(`/proxy-providers/${id}/mihomo.yaml`, origin).href;
    if (native.url !== url)
      throw new DiagnosticError(
        `Invalid proxy-providers[${index}].url. Check the Worker origin and provider ID against publish.base-url and proxy-providers.yaml.`,
      );
  }

  for (const [index, group] of groups.entries()) {
    if (group.use?.some((name) => !Object.hasOwn(providers, name)))
      throw new DiagnosticError(
        `proxy-groups[${index}].use references an undeclared provider.`,
      );
    const fallback = group["empty-fallback"];
    if (
      fallback &&
      (fallback === "GLOBAL" ||
        !(
          BUILTIN_TARGETS.has(fallback) ||
          proxies.some((p) => p.name === fallback)
        ))
    )
      throw new DiagnosticError(
        `proxy-groups[${index}] has an invalid empty-fallback proxy.`,
      );
    if (
      !group.proxies?.length &&
      !group.use?.length &&
      !group["include-all"] &&
      !(group["include-all-providers"] && names.length) &&
      !group["include-all-proxies"]
    )
      throw new DiagnosticError(`proxy-groups[${index}] has no members.`);
  }

  assertReferencesExist(profile);
  assertAcyclicOutbounds(profile);
  const config = removePrivateFields(profile);
  parseSchema(schemas[target], config, "the generated configuration");
  return YAML.stringify(config, { aliasDuplicateObjects: false });
}

function removePrivateFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(removePrivateFields);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !key.startsWith("__"))
      .map(([key, child]) => [key, removePrivateFields(child)]),
  );
}

function assertReferencesExist(config: NativeConfig): void {
  const proxies = config.proxies ?? [];
  const groups = config["proxy-groups"] ?? [];
  const targets = collectTargets(proxies, groups);
  for (const [index, group] of groups.entries()) {
    for (const [position, member] of (group.proxies ?? []).entries()) {
      if (!targets.has(member)) {
        throw new DiagnosticError(
          `proxy-groups[${index}].proxies[${position}] references an unknown proxy or group.`,
        );
      }
    }
  }
  for (const [index, proxy] of proxies.entries()) {
    const dialer = proxy["dialer-proxy"];
    if (
      dialer !== undefined &&
      (typeof dialer !== "string" || !targets.has(dialer))
    ) {
      throw new DiagnosticError(
        `Generated proxies[${index}].dialer-proxy references an unknown proxy or group.`,
      );
    }
  }
  for (const [index, rule] of (config.rules ?? []).entries()) {
    const fields = rule.split(",");
    const type = fields[0]?.trim();
    const provider = fields[1]?.trim();
    if (
      type === "RULE-SET" &&
      (!provider || !Object.hasOwn(config["rule-providers"] ?? {}, provider))
    ) {
      throw new DiagnosticError(
        `rules[${index}] references an unknown rule provider. Check rule-providers.`,
      );
    }
    const target = ruleTarget(fields);
    if (target && !targets.has(target))
      throw new DiagnosticError(
        `rules[${index}] references an unknown proxy or group.`,
      );
  }
}

function assertAcyclicOutbounds(config: NativeConfig): void {
  const proxies = config.proxies ?? [];
  const groups = config["proxy-groups"] ?? [];
  const edges = proxyReferences(proxies, groups);
  const active = new Set<string>();
  const complete = new Set<string>();
  const visit = (name: string): void => {
    if (complete.has(name)) return;
    if (active.has(name)) {
      const group = groups.findIndex((item) => item.name === name);
      const location =
        group >= 0
          ? `proxy-groups[${group}]`
          : `proxies[${proxies.findIndex((item) => item.name === name)}]`;
      throw new DiagnosticError(
        `Circular proxy or group reference at ${location}.`,
      );
    }
    active.add(name);
    for (const member of edges.get(name)!) if (edges.has(member)) visit(member);
    active.delete(name);
    complete.add(name);
  };
  for (const name of edges.keys()) visit(name);
}

function proxyReferences(
  proxies: NativeProxy[],
  groups: NonNullable<NativeConfig["proxy-groups"]>,
): Map<string, string[]> {
  const edges = new Map(
    groups.map((group) => [group.name, group.proxies ?? []]),
  );
  for (const proxy of proxies) {
    edges.set(
      proxy.name,
      typeof proxy["dialer-proxy"] === "string" ? [proxy["dialer-proxy"]] : [],
    );
  }
  return edges;
}

function ruleTarget(fields: string[]): string | undefined {
  const type = fields[0]?.trim();
  if (type === "SUB-RULE") return undefined;
  let index = fields.length - 1;
  const minimumIndex = type === "MATCH" ? 1 : 2;
  while (
    index > minimumIndex &&
    RULE_TRAILING_OPTIONS.has(fields[index]!.trim())
  )
    index--;
  return fields[index]?.trim();
}

function collectTargets(
  proxies: NativeProxy[],
  groups: NonNullable<NativeConfig["proxy-groups"]>,
): Set<string> {
  const targets = new Set(BUILTIN_TARGETS);
  for (const [field, entries] of [
    ["proxies", proxies],
    ["proxy-groups", groups],
  ] as const) {
    for (const [index, { name }] of entries.entries()) {
      if (targets.has(name)) {
        throw new DiagnosticError(
          `Duplicate proxy or group name at ${field}[${index}].name. Check built-in names and provider name overrides.`,
        );
      }
      targets.add(name);
    }
  }
  return targets;
}
