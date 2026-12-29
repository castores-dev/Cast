import pg from 'pg';

// bigint/numeric columns come back as JS numbers; ids never get near 2^53.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

export type Db = pg.Pool;

export function createPool(url: string): Db {
  return new pg.Pool({ connectionString: url, max: 10 });
}

// At boot the database (in Docker Desktop) can come up well after the coordinator: keep trying.
export async function waitForDb(db: Db, timeoutMs = 10 * 60_000, log = console.log): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (let attempt = 1; ; attempt++) {
    try {
      await db.query('SELECT 1');
      return;
    } catch (e: any) {
      if (Date.now() > until) throw e;
      if (attempt === 1 || attempt % 6 === 0) log(`waiting for the database (${e?.code ?? e?.message})…`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}
