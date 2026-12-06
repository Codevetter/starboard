import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { STAR_GROWTH_30D_SQL, starSnapshotStatement } from '@/lib/star-snapshot';

it('skips flat retries, preserves movement and starts a new daily checkpoint', () => {
  const db = new DatabaseSync(':memory:');
  try {
    let now = '2026-12-05 23:59:59';
    db.function('datetime', () => now);
    db.function('date', (_value) => now.slice(0, 10));
    db.exec(`CREATE TABLE repo_star_snapshots (
      repo_id INTEGER, stargazers_count INTEGER, captured_at TEXT DEFAULT (datetime()),
      PRIMARY KEY (repo_id, captured_at)
    )`);

    const observe = (repo: number, stars: number) => {
      const statement = starSnapshotStatement(repo, stars);
      return db.prepare(statement.sql).run(...statement.args).changes;
    };
    expect(observe(1, 10)).toBe(1);
    for (let i = 0; i < 100; i++) expect(observe(1, 10)).toBe(0);
    now = '2026-12-06 00:00:00';
    expect(observe(1, 10)).toBe(1);
    now = '2026-12-06 00:00:01';
    expect(observe(1, 9)).toBe(1);
    now = '2026-12-06 00:00:02';
    expect(observe(1, 10)).toBe(1);
    expect(observe(2, 10)).toBe(1);
    expect(
      db
        .prepare(
          'SELECT stargazers_count AS stars FROM repo_star_snapshots WHERE repo_id=1 ORDER BY captured_at'
        )
        .all()
        .map((row) => row.stars)
    ).toEqual([10, 10, 9, 10]);
  } finally {
    db.close();
  }
});

it('reports growth using only in-window observations, including flat and falling counts', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE repos (id INTEGER PRIMARY KEY);
      CREATE TABLE repo_star_snapshots (repo_id INTEGER, stargazers_count INTEGER, captured_at TEXT, PRIMARY KEY(repo_id,captured_at));
      INSERT INTO repos VALUES (1),(2),(3),(4),(5);
      INSERT INTO repo_star_snapshots VALUES
       (2, 5, datetime('now','-35 days')), (2, 10, datetime('now')),
       (3, 5, datetime('now','-30 days')), (3, 5, datetime('now')),
       (4, 4, datetime('now','-5 days')), (4, 10, datetime('now','-2 days')), (4, 2,datetime('now')),
       (5, 40, datetime('now','-32 days')), (5, 10, datetime('now','-4 days')), (5, 27, datetime('now'))`);
    const records = db
      .prepare(`SELECT ${STAR_GROWTH_30D_SQL} AS growth FROM repos r ORDER BY id`)
      .all();
    expect(records.map((row) => row.growth)).toEqual([null, null, 0, -2, 17]);
  } finally {
    db.close();
  }
});
