import { compilePattern } from "../core/filter";
import type { ProviderOptions } from "../core/provider";
import type { NativeProxy } from "../core/snapshot";
import { normalizeProviderProxies } from "./name";

/**
 * Apply provider transformations to a copy, before native clients see the
 * nodes.
 */
export function prepareProviderProxies(
  proxies: readonly NativeProxy[],
  provider: ProviderOptions,
): NativeProxy[] {
  const prepared = proxies.map((proxy) => ({ ...proxy }));
  const sourceNames = prepared.map((proxy) => proxy.name);
  normalizeProviderProxies(prepared, provider);
  const names = new Map(
    sourceNames.map((sourceName, index) => [sourceName, prepared[index]!.name]),
  );
  const skipCertVerify = provider.override?.["skip-cert-verify"];
  for (const proxy of prepared) {
    const dialer = proxy["dialer-proxy"];
    if (typeof dialer === "string" && names.has(dialer)) {
      proxy["dialer-proxy"] = names.get(dialer)!;
    }
    if (skipCertVerify !== undefined) {
      proxy["skip-cert-verify"] = skipCertVerify;
    }
  }
  const include =
    provider.filter === undefined ? undefined : compilePattern(provider.filter);
  const exclude =
    provider["exclude-filter"] === undefined
      ? undefined
      : compilePattern(provider["exclude-filter"]);
  const excludedTypes = new Set(
    (provider["exclude-type"] ?? "")
      .split("|")
      .filter(Boolean)
      .map((type) => type.toLowerCase()),
  );
  return prepared.filter(
    (proxy) =>
      (!include || include.test(proxy.name)) &&
      !exclude?.test(proxy.name) &&
      !excludedTypes.has(proxy.type.toLowerCase()),
  );
}
