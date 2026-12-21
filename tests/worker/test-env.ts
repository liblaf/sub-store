type Metadata = { headers?: Record<string, string> };
type StoredArtifact = { body: string; metadata?: Metadata };

export function createEnv(
  setup: {
    token?: string;
    entries?: Record<string, StoredArtifact>;
    failKey?: string;
  } = {},
) {
  const entries = new Map(Object.entries(setup.entries ?? {}));
  const writes: string[] = [];
  const env = {
    KV: {
      getWithMetadata(
        key: string,
      ): Promise<KVNamespaceGetWithMetadataResult<string, Metadata>> {
        const entry = entries.get(key);
        return Promise.resolve({
          value: entry?.body ?? null,
          metadata: entry?.metadata ?? null,
          cacheStatus: null,
        });
      },
      put(
        key: string,
        body: string,
        options?: KVNamespacePutOptions,
      ): Promise<void> {
        writes.push(key);
        if (key === setup.failKey)
          return Promise.reject(new Error("KV write failed"));
        entries.set(key, {
          body,
          metadata: options?.metadata as Metadata | undefined,
        });
        return Promise.resolve();
      },
    } as KVNamespace,
    ...(setup.token === undefined ? {} : { SUB_STORE_API_TOKEN: setup.token }),
  } as Env;
  return { env, entries, writes };
}
