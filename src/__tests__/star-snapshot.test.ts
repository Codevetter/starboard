import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { starSnapshotStatement } from '@/lib/star-snapshot';

it('skips flat retries, preserves movement and starts a new daily checkpoint', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE repo_star_snapshots (
      repo_id INTEGER, stargazers_count INTEGER, captured_at TEXT DEFAULT (datetime('now')),
      PRIMARY KEY (repo_id, captured_at)
    )`);
    db.exec("INSERT INTO repo_star_snapshots VALUES (1, 10, datetime('now', '-1 day'))");
    const observe = (repo: number, stars: number) => {
      const statement = starSnapshotStatement(repo, stars);
      return db.prepare(statement.sql).run(...statement.args).changes;
    };
    expect(observe(1, 10)).toBe(1);
    for (let i = 0; i < 100; i++) expect(observe(1, 10)).toBe(0);
    expect(observe(1, 9)).toBe(1);
    expect(observe(1, 10)).toBe(1);
    expect(observe(2, 10)).toBe(1);
    const latest = db
      .prepare(
        'SELECT stargazers_count AS stars FROM repo_star_snapshots WHERE repo_id=1 ORDER BY captured_at DESC LIMIT 1'
      )
      .get();
    expect(latest?.stars).toBe(10);
  } finally {
    db.close();
  }
});
