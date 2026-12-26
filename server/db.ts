import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';
import { config } from './config.ts';

export interface Queryable {
  query<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Queryable {
  exec(sql: string): Promise<void>;
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Real Postgres when DATABASE_URL is set, otherwise embedded Postgres (PGlite). Same SQL for both. */
export async function createDb(dataDir: string = config.pgliteDir): Promise<Db> {
  if (config.databaseUrl) {
    const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 8 });
    pool.on('error', (e) => console.error('postgres pool error', e.message));
    return {
      query: async <T>(sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows as T[],
      exec: async (sql) => { await pool.query(sql); },
      tx: async (fn) => {
        const c = await pool.connect();
        try {
          await c.query('BEGIN');
          const out = await fn({ query: async <T>(s: string, p: unknown[] = []) => (await c.query(s, p)).rows as T[] });
          await c.query('COMMIT');
          return out;
        } catch (e) {
          await c.query('ROLLBACK');
          throw e;
        } finally {
          c.release();
        }
      },
      close: () => pool.end(),
    };
  }
  const lite = new PGlite(dataDir === 'memory://' ? undefined : dataDir);
  await lite.waitReady;
  return {
    query: async <T>(sql: string, p: unknown[] = []) => (await lite.query<T>(sql, p)).rows,
    exec: async (sql) => { await lite.exec(sql); },
    tx: (fn) => lite.transaction((t) => fn({ query: async <T>(s: string, p: unknown[] = []) => (await t.query<T>(s, p)).rows })) as any,
    close: () => lite.close(),
  };
}
