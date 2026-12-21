import YAML from "yaml";
import type { ZodType } from "zod";

import { DiagnosticError, parseSchema } from "@/lib/diagnostics";

import { compilePattern } from "./filter";
import type { Profile } from "./profile";

export type NativeProxy = {
  name: string;
  type: string;
  [key: string]: unknown;
};
type NativeGroup = { name: string; proxies: string[]; [key: string]: unknown };
type NativeConfig = {
  proxies: NativeProxy[];
  "proxy-groups": NativeGroup[];
  rules?: string[];
  "rule-providers"?: Record<string, unknown>;
  [key: string]: unknown;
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
const GROUP_BUILD_FIELDS = new Set([
  "use",
  "filter",
  "exclude-filter",
  "exclude-type",
  "include-all",
  "include-all-proxies",
  "include-all-providers",
]);

/**
 * Expand provider references into explicit members while retaining nested
 * groups.
 */
export function compileProfile(
  profile: Profile,
  providers: ReadonlyMap<string, NativeProxy[]>,
  infoProxies: NativeProxy[],
): NativeConfig {
  const providerNames = Object.keys(profile["proxy-providers"]);
  for (const name of providerNames) {
    if (!providers.has(name))
      throw new Error(`Missing provider snapshot: ${name}`);
  }
  for (const name of providers.keys()) {
    if (!Object.hasOwn(profile["proxy-providers"], name)) {
      throw new Error(`Undeclared provider snapshot: ${name}`);
    }
  }
  const allProviderProxies = providerNames.flatMap((name) =>
    providers.get(name)!,
  );
  const proxies = [...profile.proxies, ...allProviderProxies, ...infoProxies];
  const targets = collectTargets(proxies, profile["proxy-groups"]);
  for (const [index, name] of providerNames.entries()) {
    if (targets.has(name))
      throw new DiagnosticError(
        `proxy-providers[${index}] has the same name as a proxy or group.`,
      );
  }

  const groups: NativeGroup[] = profile["proxy-groups"].map((group, index) => {
    const names = [...group.proxies];
    const include =
      group.filter === undefined ? undefined : compilePattern(group.filter);
    const exclude =
      group["exclude-filter"] === undefined
        ? undefined
        : compilePattern(group["exclude-filter"]);
    const excludedTypes = new Set(
      (group["exclude-type"] ?? "")
        .split("|")
        .filter(Boolean)
        .map((type) => type.toLowerCase()),
    );
    const append = (entries: NativeProxy[]): void => {
      for (const proxy of entries) {
        if (include && !include.test(proxy.name)) continue;
        if (
          exclude?.test(proxy.name) ||
          excludedTypes.has(proxy.type.toLowerCase())
        )
          continue;
        names.push(proxy.name);
      }
    };
    for (const [source, name] of group.use.entries()) {
      if (name === "$info") append(infoProxies);
      else if (providers.has(name)) append(providers.get(name)!);
      else
        throw new DiagnosticError(
          `proxy-groups[${index}].use[${source}] references an unknown provider. Use proxies for proxy or group references.`,
        );
    }
    if (group["include-all"] || group["include-all-proxies"])
      append(profile.proxies);
    if (group["include-all"] || group["include-all-providers"])
      append(allProviderProxies);
    return {
      ...Object.fromEntries(
        Object.entries(group).filter(([key]) => !GROUP_BUILD_FIELDS.has(key)),
      ),
      name: group.name,
      proxies: [...new Set(names)],
    };
  });

  const config = removePrivateFields({
    ...Object.fromEntries(
      Object.entries(profile).filter(
        ([key]) => key !== "sub-store" && key !== "proxy-providers",
      ),
    ),
    proxies,
    "proxy-groups": groups,
  }) as NativeConfig;
  applyEmptyFallbacks(config);
  assertReferencesExist(config);
  assertAcyclicOutbounds(config);
  const postprocessed = removeEmptyProxyGroups(config);
  assertReferencesExist(postprocessed);
  assertAcyclicOutbounds(postprocessed);
  assertInfoProxiesAreDisplayOnly(
    postprocessed,
    new Set(infoProxies.map(({ name }) => name)),
  );
  return postprocessed;
}

export function renderProfile(options: {
  profile: Profile;
  providers: ReadonlyMap<string, NativeProxy[]>;
  infoProxies: NativeProxy[];
  schema: ZodType<NativeConfig>;
}): string {
  const config = compileProfile(
    options.profile,
    options.providers,
    options.infoProxies,
  );
  const output = parseSchema(
    options.schema,
    config,
    "the generated configuration",
  );
  return YAML.stringify(output, { aliasDuplicateObjects: false });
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

function applyEmptyFallbacks(config: NativeConfig): void {
  const proxies = new Set([
    ...BUILTIN_TARGETS,
    ...config.proxies.map((proxy) => proxy.name),
  ]);
  proxies.delete("GLOBAL");
  for (const [index, group] of config["proxy-groups"].entries()) {
    const fallback = group["empty-fallback"];
    if (fallback === undefined) continue;
    if (typeof fallback !== "string" || !proxies.has(fallback)) {
      throw new DiagnosticError(
        `proxy-groups[${index}] has an invalid empty-fallback proxy.`,
      );
    }
    if (group.proxies.length === 0) group.proxies = [fallback];
  }
}

function removeEmptyProxyGroups(config: NativeConfig): NativeConfig {
  let groups = config["proxy-groups"];
  while (true) {
    applyEmptyFallbacks({ ...config, "proxy-groups": groups });
    const emptyNames = new Set(
      groups
        .filter((group) => !group.proxies.length)
        .map((group) => group.name),
    );
    if (!emptyNames.size) break;
    for (const [index, rule] of (config.rules ?? []).entries()) {
      const target = ruleTarget(rule.split(","));
      if (target && emptyNames.has(target)) {
        throw new DiagnosticError(
          `rules[${index}] targets an empty proxy group. Check provider filters and group membership.`,
        );
      }
    }
    groups = groups
      .filter((group) => !emptyNames.has(group.name))
      .map((group) => ({
        ...group,
        proxies: group.proxies.filter((name) => !emptyNames.has(name)),
      }));
  }
  return { ...config, "proxy-groups": groups };
}

function assertReferencesExist(config: NativeConfig): void {
  const targets = collectTargets(config.proxies, config["proxy-groups"]);
  for (const [index, group] of config["proxy-groups"].entries()) {
    for (const [position, member] of group.proxies.entries()) {
      if (!targets.has(member)) {
        throw new DiagnosticError(
          `proxy-groups[${index}].proxies[${position}] references an unknown proxy or group.`,
        );
      }
    }
  }
  for (const [index, proxy] of config.proxies.entries()) {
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
  const edges = proxyReferences(config);
  const active = new Set<string>();
  const complete = new Set<string>();
  const visit = (name: string): void => {
    if (complete.has(name)) return;
    if (active.has(name)) {
      const group = config["proxy-groups"].findIndex(
        (item) => item.name === name,
      );
      const location =
        group >= 0
          ? `proxy-groups[${group}]`
          : `proxies[${config.proxies.findIndex((item) => item.name === name)}]`;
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

function proxyReferences(config: NativeConfig): Map<string, string[]> {
  const edges = new Map(
    config["proxy-groups"].map((group) => [group.name, group.proxies]),
  );
  for (const proxy of config.proxies) {
    edges.set(
      proxy.name,
      typeof proxy["dialer-proxy"] === "string" ? [proxy["dialer-proxy"]] : [],
    );
  }
  return edges;
}

function assertInfoProxiesAreDisplayOnly(
  config: NativeConfig,
  infoNames: Set<string>,
): void {
  if (!infoNames.size) return;
  const edges = proxyReferences(config);
  const reachesInfo = new Map<string, boolean>();
  const visit = (name: string): boolean => {
    if (infoNames.has(name)) return true;
    if (reachesInfo.has(name)) return reachesInfo.get(name)!;
    const result = (edges.get(name) ?? []).some(visit);
    reachesInfo.set(name, result);
    return result;
  };
  const assertRoutingTarget = (target: unknown): void => {
    if (typeof target === "string" && visit(target)) {
      throw new DiagnosticError(
        "Routing references a display-only Info Proxy. Keep $info separate from routing targets.",
      );
    }
  };
  const subRules = isRecord(config["sub-rules"]) ? config["sub-rules"] : {};
  const visitedSubRules = new Set<string>();
  const visitSubRule = (name: string): void => {
    if (visitedSubRules.has(name) || !Object.hasOwn(subRules, name)) return;
    visitedSubRules.add(name);
    visitRules(subRules[name]);
  };
  const visitRules = (rules: unknown): void => {
    if (!Array.isArray(rules)) return;
    for (const rule of rules) {
      if (typeof rule !== "string") continue;
      const fields = rule.split(",");
      if (fields[0]?.trim() === "SUB-RULE") visitSubRule(fields.at(-1)!.trim());
      else assertRoutingTarget(ruleTarget(fields));
    }
  };
  visitRules(config.rules);
  for (const proxy of config.proxies)
    assertRoutingTarget(proxy["dialer-proxy"]);
  if (Array.isArray(config.listeners)) {
    for (const listener of config.listeners) {
      if (!isRecord(listener)) continue;
      if (typeof listener.proxy === "string" && listener.proxy !== "") {
        assertRoutingTarget(listener.proxy);
      } else if (typeof listener.rule === "string") {
        visitSubRule(listener.rule);
      }
    }
  }
  if (isRecord(config.dns)) {
    const visitServers = (servers: unknown): void => {
      if (Array.isArray(servers)) {
        for (const server of servers) visitServers(server);
      } else if (typeof servers === "string" && servers.includes("#")) {
        let fragment: string;
        try {
          fragment = decodeURIComponent(
            servers.slice(servers.indexOf("#") + 1),
          );
        } catch {
          return;
        }
        // Mihomo uses the last fragment item without '=' as the proxy or interface name.
        const selector = fragment
          .split("&")
          .filter((item) => !item.includes("="))
          .at(-1);
        assertRoutingTarget(selector);
      }
    };
    for (const key of [
      "default-nameserver",
      "nameserver",
      "fallback",
      "proxy-server-nameserver",
      "direct-nameserver",
    ]) {
      visitServers(config.dns[key]);
    }
    for (const key of ["nameserver-policy", "proxy-server-nameserver-policy"]) {
      const policy = config.dns[key];
      if (isRecord(policy))
        for (const servers of Object.values(policy)) visitServers(servers);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
  groups: NativeGroup[],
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
