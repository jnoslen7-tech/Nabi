import { PGlite } from '@electric-sql/pglite';

/**
 * In-process Postgres (PGlite) loaded with the real Supabase migrations, so the
 * plpgsql engine can be tested against the TypeScript one without a server.
 *
 * Migrations are read verbatim from supabase/migrations/ in filename order.
 * Supabase-only pieces are stubbed here rather than edited in the migrations:
 *   - roles `anon` and `authenticated` (targets of GRANT/REVOKE)
 *   - the `supabase_realtime` publication is simply absent; 001 already
 *     tolerates that (it catches undefined_object).
 *   - pg_net and Vault are absent; 003 guards its `create extension` and its
 *     trigger skips silently without them (push.test.ts adds stand-ins).
 */
const MIGRATIONS = import.meta.glob('../../../../supabase/migrations/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

export function migrationNames(): string[] {
  return Object.keys(MIGRATIONS)
    .map((p) => p.split('/').pop()!)
    .sort();
}

export interface DbOptions {
  /** Load migrations up to and including this file name (default: all). */
  upTo?: string;
}

export async function createDb(opts: DbOptions = {}): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
    end $$;
  `);
  const files = Object.keys(MIGRATIONS).sort();
  for (const path of files) {
    const name = path.split('/').pop()!;
    await db.exec(MIGRATIONS[path]);
    if (opts.upTo && name === opts.upTo) break;
  }
  return db;
}

/** Run one migration file (by file name) on an existing database. */
export async function runMigration(db: PGlite, name: string): Promise<void> {
  const path = Object.keys(MIGRATIONS).find((p) => p.endsWith(`/${name}`));
  if (!path) throw new Error(`No migration named ${name}`);
  await db.exec(MIGRATIONS[path]);
}

/** Recursively sort object keys so jsonb (which reorders keys) compares equal to JS objects. */
export function normalize<T>(value: T): T {
  if (Array.isArray(value)) return value.map(normalize) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as object).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = normalize(v);
    }
    return out as T;
  }
  return value;
}

/** Postgres `raise exception` text, without driver prefixes. */
export function pgMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
