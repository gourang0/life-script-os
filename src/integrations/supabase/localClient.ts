/**
 * A small in-browser stand-in for the Supabase client.
 *
 * It backs the demo with sample data kept in this browser's localStorage, so the
 * demo works with no database and never sends a request. It covers only the
 * query-builder, auth, realtime, storage and function calls this app makes.
 */

import { AuthRetryableFetchError } from '@supabase/supabase-js';

export type Row = Record<string, unknown>;
export type Tables = Record<string, Row[]>;

interface LocalError {
  message: string;
  code?: string;
}

interface LocalResult {
  data: unknown;
  error: LocalError | null;
  count: number | null;
}

export interface LocalUser {
  id: string;
  email: string;
  user_metadata: Record<string, unknown>;
}

interface LocalSession {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  user: LocalUser;
}

export interface LocalClientOptions {
  /** localStorage key that holds the sample database. */
  storageKey: string;
  /** Builds the starting rows. Runs again on each new day so dates stay current. */
  seed: () => Tables;
  /** Column defaults per table, as the real schema would fill them. */
  defaults?: Record<string, Row>;
  /** The signed-in user, or null when nobody is signed in. */
  getUser?: () => LocalUser | null;
  onSignOut?: () => void;
  /** Local versions of the edge functions, keyed by name. A thrown error is returned to the caller. */
  functions?: Record<string, (body: Row, db: LocalDatabase) => unknown>;
}

export interface LocalDatabase {
  rows: (table: string) => Row[];
  upsert: (table: string, row: Row, conflictColumns: string[]) => void;
}

type Listener = (payload: { eventType: string; new: Row; old: Row }) => void;
type AuthListener = (event: string, session: LocalSession | null) => void;
type Filter = (row: Row) => boolean;

const today = () => new Date().toDateString();
const newId = () => crypto.randomUUID();
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const compare = (a: unknown, b: unknown): number => {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const left = String(a);
  const right = String(b);
  return left < right ? -1 : left > right ? 1 : 0;
};

const readAsDataUrl = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

export function createLocalClient(options: LocalClientOptions) {
  const { storageKey, seed, defaults = {}, functions = {} } = options;
  const getUser = options.getUser ?? (() => null);

  let cache: { seededOn: string; tables: Tables } | null = null;
  const listeners = new Map<string, Set<Listener>>();
  const uploads = new Map<string, string>();
  const authListeners = new Set<AuthListener>();

  const save = () => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(cache));
    } catch {
      // Private mode or a full disk: the in-memory copy still works.
    }
  };

  const load = (): Tables => {
    if (!cache) {
      try {
        cache = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      } catch {
        cache = null;
      }
    }
    if (!cache || cache.seededOn !== today()) {
      cache = { seededOn: today(), tables: clone(seed()) };
      save();
    }
    return cache.tables;
  };

  const rowsOf = (table: string): Row[] => {
    const tables = load();
    tables[table] ??= [];
    return tables[table];
  };

  const emit = (table: string, eventType: string, next: Row, old: Row) => {
    const targets = [...(listeners.get(table) ?? [])];
    setTimeout(() => targets.forEach((fn) => fn({ eventType, new: clone(next), old: clone(old) })), 0);
  };

  const insertRow = (table: string, values: Row): Row => {
    const now = new Date().toISOString();
    const row: Row = { id: newId(), created_at: now, updated_at: now, ...clone(defaults[table] ?? {}), ...clone(values) };
    rowsOf(table).push(row);
    emit(table, 'INSERT', row, {});
    return row;
  };

  const updateRow = (table: string, row: Row, values: Row): Row => {
    const old = clone(row);
    Object.assign(row, clone(values));
    if ('updated_at' in row) row.updated_at = new Date().toISOString();
    emit(table, 'UPDATE', row, old);
    return row;
  };

  const upsertRow = (table: string, values: Row, conflictColumns: string[]): Row => {
    const existing = rowsOf(table).find((row) =>
      conflictColumns.every((column) => values[column] !== undefined && row[column] === values[column]),
    );
    return existing ? updateRow(table, existing, values) : insertRow(table, values);
  };

  /** Resolves `badge:badges(*)` or `courses(title)` through the `badge_id` style column. */
  const embed = (row: Row, columns: string): Row => {
    const result = clone(row);
    for (const [, alias, table] of columns.matchAll(/(?:(\w+)\s*:\s*)?(\w+)\s*\([^)]*\)/g)) {
      const foreignKey = `${table.replace(/s$/, '')}_id`;
      const match = rowsOf(table).find((candidate) => candidate.id === row[foreignKey]);
      result[alias ?? table] = match ? clone(match) : null;
    }
    return result;
  };

  const from = (table: string) => {
    const filters: Filter[] = [];
    const orders: { column: string; ascending: boolean }[] = [];
    let action: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select';
    let payload: Row[] = [];
    let conflictColumns = ['id'];
    let columns = '*';
    let returning = true;
    let limit = Infinity;
    let cardinality: 'many' | 'one' | 'maybe' = 'many';
    let wantCount = false;
    let headOnly = false;

    const write = (kind: typeof action, values: Row | Row[]) => {
      action = kind;
      payload = Array.isArray(values) ? values : [values];
      returning = false;
      return builder;
    };

    const where = (filter: Filter) => {
      filters.push(filter);
      return builder;
    };

    const present = (column: string, test: (value: unknown) => boolean) =>
      where((row) => row[column] !== null && row[column] !== undefined && test(row[column]));

    const execute = (): LocalResult => {
      const matches = () => rowsOf(table).filter((row) => filters.every((filter) => filter(row)));
      let found: Row[];

      if (action === 'insert') {
        found = payload.map((values) => insertRow(table, values));
      } else if (action === 'upsert') {
        found = payload.map((values) => upsertRow(table, values, conflictColumns));
      } else if (action === 'update') {
        found = matches().map((row) => updateRow(table, row, payload[0]));
      } else if (action === 'delete') {
        found = matches();
        load()[table] = rowsOf(table).filter((row) => !found.includes(row));
        found.forEach((row) => emit(table, 'DELETE', {}, row));
      } else {
        found = matches();
      }
      if (action !== 'select') save();

      const count = wantCount ? found.length : null;
      if (headOnly || !returning) return { data: null, error: null, count };

      const sorted = [...found].sort((a, b) => {
        for (const { column, ascending } of orders) {
          const aMissing = a[column] === null || a[column] === undefined;
          const bMissing = b[column] === null || b[column] === undefined;
          // Postgres sorts nulls last when ascending and first when descending.
          const order = aMissing || bMissing ? Number(aMissing) - Number(bMissing) : compare(a[column], b[column]);
          if (order !== 0) return ascending ? order : -order;
        }
        return 0;
      });
      const data = sorted.slice(0, limit).map((row) => embed(row, columns));

      if (cardinality === 'many') return { data, error: null, count };
      if (data.length === 1) return { data: data[0], error: null, count };
      if (data.length === 0 && cardinality === 'maybe') return { data: null, error: null, count };
      return {
        data: null,
        error: { code: 'PGRST116', message: `Expected one row in ${table}, found ${data.length}` },
        count,
      };
    };

    const builder = {
      select: (requested = '*', selectOptions: { count?: string; head?: boolean } = {}) => {
        columns = requested;
        returning = true;
        wantCount = Boolean(selectOptions.count);
        headOnly = Boolean(selectOptions.head);
        return builder;
      },
      insert: (values: Row | Row[]) => write('insert', values),
      update: (values: Row) => write('update', values),
      upsert: (values: Row | Row[], upsertOptions: { onConflict?: string } = {}) => {
        conflictColumns = (upsertOptions.onConflict ?? 'id').split(',').map((column) => column.trim());
        return write('upsert', values);
      },
      delete: () => write('delete', []),
      eq: (column: string, value: unknown) => present(column, (current) => current === value),
      neq: (column: string, value: unknown) => present(column, (current) => current !== value),
      gt: (column: string, value: unknown) => present(column, (current) => compare(current, value) > 0),
      gte: (column: string, value: unknown) => present(column, (current) => compare(current, value) >= 0),
      lt: (column: string, value: unknown) => present(column, (current) => compare(current, value) < 0),
      lte: (column: string, value: unknown) => present(column, (current) => compare(current, value) <= 0),
      in: (column: string, values: unknown[]) => present(column, (current) => values.includes(current)),
      is: (column: string, value: unknown) => where((row) => (row[column] ?? null) === value),
      order: (column: string, orderOptions: { ascending?: boolean } = {}) => {
        orders.push({ column, ascending: orderOptions.ascending !== false });
        return builder;
      },
      limit: (count: number) => {
        limit = count;
        return builder;
      },
      single: () => {
        cardinality = 'one';
        return builder;
      },
      maybeSingle: () => {
        cardinality = 'maybe';
        return builder;
      },
      then: <A, B>(
        onFulfilled?: ((value: LocalResult) => A | PromiseLike<A>) | null,
        onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
      ) => Promise.resolve().then(execute).then(onFulfilled, onRejected),
    };

    return builder;
  };

  const getSession = (): LocalSession | null => {
    const user = getUser();
    return user
      ? { access_token: 'demo', refresh_token: 'demo', token_type: 'bearer', expires_in: 3600, user }
      : null;
  };

  // Real accounts need the server, so the app sees the same error as when it is down.
  const refuse = async () => ({
    data: { user: null, session: null },
    error: new AuthRetryableFetchError('The account server cannot be reached.', 0),
  });

  const channel = (name: string) => {
    const registered: { table: string; listener: Listener }[] = [];
    const self = {
      name,
      on: (_type: string, config: { event?: string; table: string }, callback: Listener) => {
        registered.push({
          table: config.table,
          listener: (change) => {
            if (!config.event || config.event === '*' || config.event === change.eventType) callback(change);
          },
        });
        return self;
      },
      subscribe: () => {
        registered.forEach(({ table, listener }) => {
          if (!listeners.has(table)) listeners.set(table, new Set());
          listeners.get(table)?.add(listener);
        });
        return self;
      },
      unsubscribe: () => registered.forEach(({ table, listener }) => listeners.get(table)?.delete(listener)),
    };
    return self;
  };

  return {
    from,
    channel,
    removeChannel: async (target: { unsubscribe: () => void }) => {
      target.unsubscribe();
      return 'ok';
    },
    auth: {
      getSession: async () => ({ data: { session: getSession() }, error: null }),
      getUser: async () => ({ data: { user: getUser() }, error: null }),
      onAuthStateChange: (callback: AuthListener) => {
        authListeners.add(callback);
        const timer = setTimeout(() => callback('INITIAL_SESSION', getSession()), 0);
        const unsubscribe = () => {
          clearTimeout(timer);
          authListeners.delete(callback);
        };
        return { data: { subscription: { unsubscribe } } };
      },
      signInWithPassword: refuse,
      signInWithOAuth: refuse,
      signUp: refuse,
      resetPasswordForEmail: refuse,
      updateUser: refuse,
      signOut: async () => {
        cache = null;
        localStorage.removeItem(storageKey);
        authListeners.forEach((listener) => listener('SIGNED_OUT', null));
        options.onSignOut?.();
        return { error: null };
      },
    },
    functions: {
      invoke: async (name: string, request: { body?: Row } = {}) => {
        const db: LocalDatabase = { rows: (table) => clone(rowsOf(table)), upsert: upsertRow };
        try {
          const handler = functions[name];
          if (!handler) throw new Error('This feature needs the server, which the demo does not use.');
          const data = handler(request.body ?? {}, db);
          save();
          return { data, error: null };
        } catch (error) {
          return { data: null, error: { message: (error as Error).message } };
        }
      },
    },
    storage: {
      from: () => ({
        // Files stay in this browser as data URLs.
        upload: async (path: string, file: Blob, _options?: { upsert?: boolean }) => {
          uploads.set(path, await readAsDataUrl(file));
          return { data: { path }, error: null };
        },
        getPublicUrl: (path: string) => ({ data: { publicUrl: uploads.get(path) ?? '' } }),
      }),
    },
  };
}
