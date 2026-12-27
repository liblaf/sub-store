# Subscription configuration

A **provider** defines how to obtain a list of proxies. Each provider is served from a stable Worker URL.

A **snapshot** contains the original proxies before overrides, the time they were fetched and any available usage data. A new override can be applied to the same snapshot.

A **profile** is a directly usable Mihomo, Mihomo Smart or Stash configuration. Publishing resolves YAML merge keys and removes only `__*` fields while keeping native provider and group settings unchanged.
