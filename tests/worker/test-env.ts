export function createEnv(
  setup: {
    token?: string;
    entries?: Record<string, string>;
    failKey?: string;
  } = {},
) {
  const entries = new Map(Object.entries(setup.entries ?? {}));
  const writes: string[] = [];
  const env = {
    KV: {
      get(key: string, format?: string) {
        const value = entries.get(key);
        return Promise.resolve(
          value === undefined
            ? null
            : format === "json"
              ? JSON.parse(value)
              : value,
        );
      },
      put(key: string, body: string): Promise<void> {
        writes.push(key);
        if (key === setup.failKey)
          return Promise.reject(new Error("KV write failed"));
        entries.set(key, body);
        return Promise.resolve();
      },
    } as KVNamespace,
    SUB_STORE_API_TOKEN: setup.token,
  } as Env;
  return { env, entries, writes };
}
