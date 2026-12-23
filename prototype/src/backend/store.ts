import { kvs, WhereConditions } from '@forge/kvs';

/** The slice of storage the app needs, so unit tests can use memory instead of Forge KVS. */
export interface Store {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  list<T>(prefix: string): Promise<{ key: string; value: T }[]>;
}

export const forgeStore: Store = {
  get: (key) => kvs.get(key),
  set: (key, value) => kvs.set(key, value),
  delete: (key) => kvs.delete(key),
  async list<T>(prefix: string) {
    const out: { key: string; value: T }[] = [];
    let cursor: string | undefined;
    do {
      let query = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
      if (cursor) query = query.cursor(cursor);
      const page = await query.getMany<T>();
      out.push(...page.results.map((r) => ({ key: r.key, value: r.value })));
      cursor = page.nextCursor;
    } while (cursor);
    return out;
  },
};

export function memoryStore(initial: Record<string, unknown> = {}): Store & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>(Object.entries(initial));
  const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  return {
    data,
    get: async <T>(key: string) => clone(data.get(key) as T | undefined),
    set: async (key, value) => void data.set(key, clone(value)),
    delete: async (key) => void data.delete(key),
    list: async <T>(prefix: string) =>
      [...data.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => ({ key, value: clone(value as T) })),
  };
}

/** KVS keys. Raw IDs only; ARIs are made in the API layer. */
export const keys = {
  settings: 'settings',
  appAccountId: 'app-account-id',
  teamFieldId: 'team-field-id',
  team: (teamId: string) => `team:${teamId}`,
  request: (teamId: string, requestId: string) => `request:${teamId}:${requestId}`,
  requests: (teamId: string) => `request:${teamId}:`,
  log: (teamId: string, timestamp: string, id: string) => `log:${teamId}:${timestamp}:${id}`,
  logs: (teamId?: string) => (teamId ? `log:${teamId}:` : 'log:'),
};
