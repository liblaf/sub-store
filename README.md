<div align="center" markdown>

![sub-store](https://socialify.git.ci/liblaf/sub-store/image?description=1&forks=1&issues=1&language=1&name=1&owner=1&pattern=Transparent&pulls=1&stargazers=1&theme=Auto)

[![Bun](https://img.shields.io/badge/Bun-000000?logo=bun)](https://bun.sh)
[![Built with Cloudflare](https://workers.cloudflare.com/built-with-cloudflare.svg)](https://www.cloudflare.com/developer-platform/products/workers/)

[Changelog](https://github.com/liblaf/sub-store/blob/main/CHANGELOG.md) · [Report a bug](https://github.com/liblaf/sub-store/issues) · [Request a feature](https://github.com/liblaf/sub-store/issues)

![Rule](https://cdn.jsdelivr.net/gh/andreasbm/readme/assets/lines/rainbow.png)

</div>

`sub-store` publishes Mihomo, Mihomo Smart and Stash profiles with native remote proxy providers. Each provider has a stable Worker URL, its own traffic information and a saved copy of the last successful download.

## Choose how each subscription updates

- **`http`** is for a reusable URL that Cloudflare can reach. The Worker fetches it on every provider GET. The CLI also downloads a copy when you run `sub-store update`.
- **`file`** is for a single-use, short-lived or network-restricted URL. Paste it into the CLI when you want to refresh that provider. The Worker receives the proxies and usage data. The temporary URL stays on your machine.

Clients always download from the Worker. One provider can be shared by several profiles. A change to its name overrides applies on the next provider refresh, even if you skip downloading a new snapshot.

## Configure a workspace

Use Bun to run the CLI. Install a compatible `mihomo` on `PATH` for Mihomo profiles. The `mihomo-smart` target requires a Smart-capable binary. Stash profiles are checked against their schema.

The default location is `$XDG_CONFIG_HOME/sub-store` or `~/.config/sub-store`. The CLI reads these files together.

```text
~/.config/sub-store/
├── config.toml
├── proxy-providers.yaml
├── profiles/
│   ├── all/mihomo-smart.yaml
│   ├── all/stash.yaml
│   └── share/mihomo.yaml
└── proxy-providers/         # Local snapshots, created on update
```

1. Copy [config.example.toml](config.example.toml) to `config.toml`. Set `[publish].base-url` to your Worker origin and `[publish].token` to its upload secret. The default origin is `https://subs.liblaf.me`. Use HTTPS except for local loopback development.
2. Copy [proxy-providers.example.yaml](proxy-providers.example.yaml) to `proxy-providers.yaml`. Give each provider a unique ID and a distinct YAML path relative to the configuration folder. Keep fixed URLs and request headers private. Omit `url` for file providers.
3. Copy [profile.example.yaml](profile.example.yaml) into `profiles/`. Set `__sub-store.id` and `__sub-store.target`. Define `proxy-providers` using the client's native mapping and each provider's Worker URL, then reference them from groups with `use` or `include-all-providers: true`. Profiles can share an ID across different targets.

Generate a fresh ID for every example placeholder with `bun -e 'console.log(crypto.randomUUID())'`. Existing 20-character uppercase Crockford Base32 IDs also work. Anyone with a subscription URL can read the corresponding profile and its provider URLs. Keep the config folder private and ignore `/proxy-providers/` in Git.

### Native profiles and providers

Each file under `profiles/` is a directly usable Mihomo, Mihomo Smart or Stash configuration. Publishing resolves YAML merge keys and removes only `__*` fields (such as `__sub-store` and `__*` anchor sections), leaving all native settings unchanged.

Define `proxy-providers` using each client's native mapping. This Mihomo example refreshes the saved snapshot of `Manual` every six hours.

```yaml
proxy-providers:
  Manual:
    type: http
    url: https://subs.liblaf.me/proxy-providers/00000000-0000-4000-8000-000000000003/mihomo.yaml
    path: ./proxy-providers/Manual.yaml
    interval: 21600
    proxy: DIRECT
```

Use the same provider name as in `proxy-providers.yaml` and replace the example URL with your Worker origin and the provider's ID. The CLI checks each URL against `publish.base-url` and `proxy-providers.yaml` before prompting for temporary links. For Stash, use the same URL with its native provider options. Keep upstream URLs and credentials in the registry because clients can read the published profile.

## Update subscriptions

Run `sub-store update` with the installed CLI. From a checkout, run the following commands.

```bash
bun install --frozen-lockfile
bun run ./cli/bin/sub-store.ts update
```

Use `sub-store update --config /path/to/config.toml` to select another configuration folder. The CLI discovers non-hidden `*.yaml` files under the adjacent `profiles/` directory. It checks IDs, references and local snapshots and runs `mihomo -t` on the Mihomo targets before prompting.

For each file provider, paste the final download URL. The URL is visible as you edit it. Press Enter to submit it and clear the prompt, or leave it blank to skip the update and keep the previous snapshot.

For providers that require a direct connection, first check the route on the machine running the CLI. The CLI makes a single request without following redirects. The configuration download route on a client is independent of this request.

A successful download must contain a nonempty YAML `proxies` list. The CLI saves the original proxies and private `__sub-store` metadata together with mode `0600` using an atomic rename. It uploads each provider independently, then publishes the profiles that have all their providers available.

- A download failure produces a warning and preserves the saved data. The CLI continues with other providers and exits with a nonzero status on failures.
- If an upload fails, the snapshot stays marked as pending. Run `sub-store update` again to retry that upload without consuming a new URL.
- Skipping a file provider still synchronizes its definition. On first use, a missing remote snapshot blocks publication of profiles that depend on it.
- A Worker refresh failure serves the last usable snapshot with its original timestamp. A provider without usable data returns HTTP 503. An unknown ID returns HTTP 404.

## Client URLs

Import the URL for the desired target. The Worker prefixes each profile with `#SUBSCRIBED` and sets `Content-Disposition` to the target filename and `Profile-Update-Interval` to 24.

```text
GET /subs/<profile-id>/mihomo-smart.yaml
GET /subs/<profile-id>/mihomo.yaml
GET /subs/<profile-id>/stash.yaml
```

Profiles keep their native proxies, groups and provider settings unchanged (including `include-all-providers: true` for both Mihomo and Stash) after stripping `__*` fields. Both clients download the same YAML `proxies` list from `GET /proxy-providers/<provider-id>/mihomo.yaml`.

The Worker applies optional common-affix stripping, ordered `override.proxy-name` replacements, prefixes and suffixes to a copy. It rewrites provider-local `dialer-proxy` references, applies `override.skip-cert-verify` if configured and filters the result with `filter`, `exclude-filter` and `exclude-type`. Keep final proxy names unique.

Provider responses use the basename of `path` as the download filename and the same 24-hour interval. The Worker preserves a valid upstream `Date` and otherwise uses the snapshot time.

Both provider types save the upstream `Profile-Web-Page-Url` and `Subscription-Userinfo` values with the snapshot. The Worker forwards them unchanged, including any query parameters and custom traffic fields. Anyone with the provider URL can read those values.

- The Worker omits `Profile-Web-Page-Url` if the upstream response did not include it.
- Only when `Subscription-Userinfo` is absent does the optional `__sub-store.bwcounter` supply `download` and `total` in bytes. The monthly reset day is separate from expiry.

The JSON `Sub-Store-Status` header includes `fetchedAt`, `stale`, `usageStale` and the optional `resetDayOfMonth`. A provider HEAD reads saved metadata without contacting the upstream. The `stale` flag indicates fallback during a GET.

## Worker setup

Configure a private Workers KV binding named `KV` in [wrangler.toml](wrangler.toml) and a `SUB_STORE_API_TOKEN` secret matching the CLI token. Deploy this Worker before using the new CLI. Fixed subscription URLs, their configured headers, bandwidth-counter URLs and proxy credentials are sensitive. Keep request URL logging and tracing disabled.

Both write endpoints require bearer authentication and accept up to 10 MiB of JSON.

- `PUT /api/proxy-providers/<id>` stores a provider definition and an optional snapshot. Omitting the snapshot preserves the previous one.
- `PUT /api/profiles/<id>/artifacts` accepts a mapping from target names to complete YAML strings. It replaces only the targets supplied.

Worker reads use independent KV keys for definitions, snapshots and profiles. [Workers KV propagates changes asynchronously](https://developers.cloudflare.com/kv/concepts/how-kv-works/). A recent update can take time to appear in another location.

## Migration from static profiles

Move upstream definitions into the shared registry and point each native provider in a profile at its Worker URL. Remove groups that reference `$info` and any profile-level header overrides. Use a YAML subscription for each provider. The old mixed-format converter, 24-hour URL cache, generated Info proxies and combined traffic header have been removed.

The sole CLI command is `update`. Retire any scheduled `sub-store publish` job when switching the live installation. Keep the old configuration and Worker artifacts until the replacement profiles have been verified.
