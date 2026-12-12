import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

export type SqlParams = unknown[];

export type Sql = {
  kind: 'sqlite' | 'postgres';
  exec(sql: string): Promise<void>;
  get<T>(sql: string, params?: SqlParams): Promise<T | undefined>;
  all<T>(sql: string, params?: SqlParams): Promise<T[]>;
  run(sql: string, params?: SqlParams): Promise<{ changes: number }>;
  transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

export function dataDir(): string {
  return process.env.DATA_DIR || path.join(process.cwd(), 'data');
}

export function databaseUrl(): string {
  return process.env.DATABASE_URL?.trim() || '';
}

/** Remote Postgres, including Render, uses SSL without a private CA. Localhost stays unencrypted. */
export function postgresSsl(connectionString: string): false | { rejectUnauthorized: false } {
  try {
    const url = new URL(connectionString);
    const host = url.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return false;
    if (url.searchParams.get('sslmode') === 'disable') return false;
    return { rejectUnauthorized: false };
  } catch {
    return { rejectUnauthorized: false };
  }
}

export function bindPlaceholders(sql: string): string {
  let index = 0;
  return sql.replace(/\?/g, () => {
    index += 1;
    return `$${index}`;
  });
}

function asSql(params: SqlParams): SQLInputValue[] {
  return params as SQLInputValue[];
}

type Lock = <T>(fn: () => Promise<T>) => Promise<T>;

function createLock(): Lock {
  let tail = Promise.resolve();
  return function lock<T>(fn: () => Promise<T>): Promise<T> {
    const run = tail.then(fn, fn);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

class SqliteDb implements Sql {
  kind = 'sqlite' as const;
  private lock = createLock();

  constructor(private raw: DatabaseSync) {}

  exec(sql: string): Promise<void> {
    return this.lock(async () => {
      this.raw.exec(sql);
    });
  }

  get<T>(sql: string, params: SqlParams = []): Promise<T | undefined> {
    return this.lock(async () => this.raw.prepare(sql).get(...asSql(params)) as T | undefined);
  }

  all<T>(sql: string, params: SqlParams = []): Promise<T[]> {
    return this.lock(async () => this.raw.prepare(sql).all(...asSql(params)) as T[]);
  }

  run(sql: string, params: SqlParams = []): Promise<{ changes: number }> {
    return this.lock(async () => {
      const result = this.raw.prepare(sql).run(...asSql(params));
      return { changes: Number(result.changes) };
    });
  }

  transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T> {
    return this.lock(async () => {
      this.raw.exec('BEGIN');
      try {
        const result = await fn(this.unlocked());
        this.raw.exec('COMMIT');
        return result;
      } catch (error) {
        try {
          this.raw.exec('ROLLBACK');
        } catch {
          /* already closed */
        }
        throw error;
      }
    });
  }

  close(): Promise<void> {
    return this.lock(async () => {
      this.raw.close();
    });
  }

  private unlocked(): Sql {
    const raw = this.raw;
    const self: Sql = {
      kind: 'sqlite',
      exec: async (sql) => {
        raw.exec(sql);
      },
      get: async (sql, params = []) => raw.prepare(sql).get(...asSql(params)) as never,
      all: async (sql, params = []) => raw.prepare(sql).all(...asSql(params)) as never,
      run: async (sql, params = []) => ({ changes: Number(raw.prepare(sql).run(...asSql(params)).changes) }),
      transaction: (fn) => fn(self),
      close: async () => undefined,
    };
    return self;
  }
}

type PgPool = {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
  connect(): Promise<PgClient>;
  end(): Promise<void>;
};

type PgClient = PgPool & { release(): void };

class PostgresDb implements Sql {
  kind = 'postgres' as const;

  constructor(private pool: PgPool) {}

  private async query(sql: string, params: SqlParams = []) {
    return this.pool.query(bindPlaceholders(sql), params);
  }

  async exec(sql: string): Promise<void> {
    await this.pool.query(sql);
  }

  async get<T>(sql: string, params: SqlParams = []): Promise<T | undefined> {
    const result = await this.query(sql, params);
    return result.rows[0] as T | undefined;
  }

  async all<T>(sql: string, params: SqlParams = []): Promise<T[]> {
    const result = await this.query(sql, params);
    return result.rows as T[];
  }

  async run(sql: string, params: SqlParams = []): Promise<{ changes: number }> {
    const result = await this.query(sql, params);
    return { changes: result.rowCount ?? 0 };
  }

  async transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    const tx = clientSql(client);
    try {
      await client.query('BEGIN');
      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* already aborted */
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

function clientSql(client: PgClient): Sql {
  const query = (sql: string, params: SqlParams = []) => client.query(bindPlaceholders(sql), params);
  const self: Sql = {
    kind: 'postgres',
    exec: async (sql) => {
      await client.query(sql);
    },
    get: async (sql, params = []) => {
      const result = await query(sql, params);
      return result.rows[0] as never;
    },
    all: async (sql, params = []) => {
      const result = await query(sql, params);
      return result.rows as never;
    },
    run: async (sql, params = []) => {
      const result = await query(sql, params);
      return { changes: result.rowCount ?? 0 };
    },
    transaction: (fn) => fn(self),
    close: async () => undefined,
  };
  return self;
}

const SQLITE_SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS briefs (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  urgency TEXT NOT NULL,
  status TEXT NOT NULL,
  headline TEXT NOT NULL,
  summary TEXT NOT NULL,
  fields_json TEXT NOT NULL,
  prep_notes TEXT NOT NULL,
  transcript_json TEXT NOT NULL,
  source TEXT NOT NULL,
  structured_by TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT 'new_call',
  address TEXT NOT NULL DEFAULT '',
  assigned_tech TEXT NOT NULL DEFAULT '',
  scheduled_at INTEGER,
  internal_notes TEXT NOT NULL DEFAULT '',
  activity_json TEXT NOT NULL DEFAULT '[]',
  quote_json TEXT NOT NULL DEFAULT '',
  consent_at INTEGER,
  recording_opt_out INTEGER NOT NULL DEFAULT 0,
  share_token TEXT NOT NULL DEFAULT '',
  quality_score INTEGER,
  latency_ms INTEGER
);
CREATE TABLE IF NOT EXISTS openai_spend (
  day TEXT PRIMARY KEY,
  nanos INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS snapshots (
  brief_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  label TEXT NOT NULL,
  captured_at INTEGER,
  quality TEXT NOT NULL DEFAULT '',
  image BLOB,
  PRIMARY KEY (brief_id, idx),
  FOREIGN KEY (brief_id) REFERENCES briefs(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  brief_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  data_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS quote_audits (
  id TEXT PRIMARY KEY,
  brief_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  catalog_version TEXT NOT NULL,
  event TEXT NOT NULL,
  inputs_json TEXT NOT NULL,
  outputs_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS quote_jobs (
  id TEXT PRIMARY KEY,
  brief_id TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL,
  last_error TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS media_objects (
  key TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  bytes BLOB,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS join_links (
  token TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  brief_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS briefs_share_token ON briefs(share_token) WHERE share_token <> '';
`;

const POSTGRES_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS briefs (
    id TEXT PRIMARY KEY,
    mode TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    customer_name TEXT NOT NULL DEFAULT '',
    customer_phone TEXT NOT NULL DEFAULT '',
    urgency TEXT NOT NULL,
    status TEXT NOT NULL,
    headline TEXT NOT NULL,
    summary TEXT NOT NULL,
    fields_json TEXT NOT NULL,
    prep_notes TEXT NOT NULL,
    transcript_json TEXT NOT NULL,
    source TEXT NOT NULL,
    structured_by TEXT NOT NULL,
    stage TEXT NOT NULL DEFAULT 'new_call',
    address TEXT NOT NULL DEFAULT '',
    assigned_tech TEXT NOT NULL DEFAULT '',
    scheduled_at BIGINT,
    internal_notes TEXT NOT NULL DEFAULT '',
    activity_json TEXT NOT NULL DEFAULT '[]',
    quote_json TEXT NOT NULL DEFAULT '',
    consent_at BIGINT,
    recording_opt_out INTEGER NOT NULL DEFAULT 0,
    share_token TEXT NOT NULL DEFAULT '',
    quality_score INTEGER,
    latency_ms INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS openai_spend (
    day TEXT PRIMARY KEY,
    nanos BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS snapshots (
    brief_id TEXT NOT NULL,
    idx INTEGER NOT NULL,
    label TEXT NOT NULL,
    captured_at BIGINT,
    quality TEXT NOT NULL DEFAULT '',
    image BYTEA,
    PRIMARY KEY (brief_id, idx),
    FOREIGN KEY (brief_id) REFERENCES briefs(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS audit_events (
    id TEXT PRIMARY KEY,
    at BIGINT NOT NULL,
    brief_id TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL,
    message TEXT NOT NULL,
    data_json TEXT NOT NULL DEFAULT '{}'
  )`,
  `CREATE TABLE IF NOT EXISTS quote_audits (
    id TEXT PRIMARY KEY,
    brief_id TEXT NOT NULL,
    at BIGINT NOT NULL,
    catalog_version TEXT NOT NULL,
    event TEXT NOT NULL,
    inputs_json TEXT NOT NULL,
    outputs_json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS quote_jobs (
    id TEXT PRIMARY KEY,
    brief_id TEXT NOT NULL,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_at BIGINT NOT NULL,
    last_error TEXT NOT NULL DEFAULT '',
    created_at BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS media_objects (
    key TEXT PRIMARY KEY,
    mime TEXT NOT NULL,
    bytes BYTEA,
    created_at BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS join_links (
    token TEXT PRIMARY KEY,
    mode TEXT NOT NULL,
    brief_id TEXT NOT NULL DEFAULT '',
    created_at BIGINT NOT NULL,
    expires_at BIGINT NOT NULL,
    used_at BIGINT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS briefs_share_token ON briefs(share_token) WHERE share_token <> ''`,
];

const EXTRA_COLUMNS: [string, string][] = [
  ['stage', `TEXT NOT NULL DEFAULT 'new_call'`],
  ['address', `TEXT NOT NULL DEFAULT ''`],
  ['assigned_tech', `TEXT NOT NULL DEFAULT ''`],
  ['scheduled_at', 'BIGINT'],
  ['internal_notes', `TEXT NOT NULL DEFAULT ''`],
  ['activity_json', `TEXT NOT NULL DEFAULT '[]'`],
  ['quote_json', `TEXT NOT NULL DEFAULT ''`],
  ['consent_at', 'BIGINT'],
  ['recording_opt_out', 'INTEGER NOT NULL DEFAULT 0'],
  ['share_token', `TEXT NOT NULL DEFAULT ''`],
  ['quality_score', 'INTEGER'],
  ['latency_ms', 'INTEGER'],
];

export async function columnNames(db: Sql, table: string): Promise<Set<string>> {
  if (db.kind === 'sqlite') {
    const rows = await db.all<{ name: string }>(`PRAGMA table_info(${table})`);
    return new Set(rows.map((row) => row.name));
  }
  const rows = await db.all<{ column_name: string }>(
    'SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ?',
    [table],
  );
  return new Set(rows.map((row) => row.column_name));
}

function columnType(kind: Sql['kind'], ddl: string): string {
  if (kind === 'sqlite') return ddl.replace(/\bBIGINT\b/g, 'INTEGER');
  return ddl;
}

export async function migrate(db: Sql): Promise<void> {
  if (db.kind === 'sqlite') {
    await db.exec(SQLITE_SCHEMA);
  } else {
    for (const statement of POSTGRES_SCHEMA) await db.exec(statement);
  }
  const have = await columnNames(db, 'briefs');
  for (const [name, ddl] of EXTRA_COLUMNS) {
    if (!have.has(name)) await db.exec(`ALTER TABLE briefs ADD COLUMN ${name} ${columnType(db.kind, ddl)}`);
  }
  const shots = await columnNames(db, 'snapshots');
  const shotAdds: [string, string][] = [
    ['captured_at', 'BIGINT'],
    ['quality', `TEXT NOT NULL DEFAULT ''`],
    ['image', db.kind === 'postgres' ? 'BYTEA' : 'BLOB'],
  ];
  for (const [name, ddl] of shotAdds) {
    if (!shots.has(name)) await db.exec(`ALTER TABLE snapshots ADD COLUMN ${name} ${columnType(db.kind, ddl)}`);
  }
  const { applyTenantSchema } = await import('./schemaTenant');
  await applyTenantSchema(db);
}

let opening: Promise<Sql> | null = null;

async function connect(): Promise<Sql> {
  const url = databaseUrl();
  if (!url) {
    fs.mkdirSync(dataDir(), { recursive: true });
    const raw = new DatabaseSync(path.join(dataDir(), 'visual-intake.sqlite'), { timeout: 5000 });
    const db = new SqliteDb(raw);
    await migrate(db);
    return db;
  }
  const pg = await import('pg');
  pg.default.types.setTypeParser(20, (value: string) => Number(value));
  const pool = new pg.default.Pool({
    connectionString: url,
    ssl: postgresSsl(url),
    max: 8,
  });
  const db = new PostgresDb(pool as unknown as PgPool);
  await migrate(db);
  return db;
}

export function openDatabase(): Promise<Sql> {
  if (!opening) {
    opening = connect().catch((error) => {
      opening = null;
      throw error;
    });
  }
  return opening;
}

export async function closeDatabase(): Promise<void> {
  const current = opening;
  opening = null;
  if (!current) return;
  try {
    const db = await current;
    await db.close();
  } catch {
    /* already closed */
  }
}

export async function databaseStatus(): Promise<{ ok: boolean; driver: 'sqlite' | 'postgres'; error: string }> {
  const driver = databaseUrl() ? 'postgres' : 'sqlite';
  try {
    const db = await openDatabase();
    const row = await db.get<{ ok: number }>('SELECT 1 AS ok');
    return { ok: row?.ok === 1, driver: db.kind, error: '' };
  } catch {
    return { ok: false, driver, error: 'unavailable' };
  }
}
