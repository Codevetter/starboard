import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';

const cli = 'scripts/local-repo-vectors.mjs';
function row(id: number, x: number, y: number) {
  return { id: String(id), metadata: { repoId: id }, values: [x, y, ...Array(766).fill(0)] };
}
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'starboard-private-vectors-'));
  const index = join(dir, 'catalog.sqlite');
  const members = join(dir, 'members.json');
  writeFileSync(members, JSON.stringify([1, 2, 3]));
  const rows = [row(2, 1, 0), row(1, 1, 0), row(3, 0.1, 1)];
  const run = (action: string, args: string[] = [], input = '') =>
    JSON.parse(
      execFileSync(process.execPath, [cli, action, index, members, ...args], {
        input,
        encoding: 'utf8',
      })
    );
  const build = (records: unknown[]) =>
    run('build', [], records.map((r) => JSON.stringify(r)).join('\n'));
  return { dir, index, members, rows, run, build };
}

describe('offline repository vectors', () => {
  it('round trips half/full precision and filters both the reference and returned candidates', () => {
    const { index, members, rows, run, build } = fixture();
    expect(build(rows)).toEqual({ count: 3, halfCount: 2, fullCount: 1 });
    expect(statSync(index).mode & 0o777).toBe(0o600);
    expect(run('verify')).toEqual({ verified: 3 });
    expect(run('query', ['2', '2'])).toEqual([
      { repoId: 1, distance: 0 },
      { repoId: 2, distance: 0 },
    ]);
    writeFileSync(members, JSON.stringify([2, 3]));
    expect(run('query', ['1', '2'])).toEqual([]);
    const scoped = run('query', ['-', '2'], JSON.stringify(rows[0].values));
    expect(scoped.map((item: { repoId: number }) => item.repoId)).toEqual([2, 3]);
    expect(scoped[1].distance).toBeCloseTo(
      1 - Math.fround(0.1) / Math.hypot(Math.fround(0.1), 1),
      13
    );
  });
  it('keeps prior generations intact and refuses partial, duplicate or cross-namespace imports', () => {
    const { index, members, rows, dir, run, build } = fixture();
    build(rows);
    const attempt = (records: unknown[], target: string) =>
      spawnSync(process.execPath, [cli, 'build', target, members], {
        input: records.map((r) => JSON.stringify(r)).join('\n'),
      }).status;
    expect(attempt(rows, index)).not.toBe(0);
    for (const records of [
      rows.slice(1),
      [rows[0], rows[0], rows[2]],
      [...rows.slice(1), { ...rows[0], namespace: 'private' }],
      [...rows.slice(1), row(4, 1, 0)],
    ]) {
      expect(attempt(records, join(dir, 'new.sqlite'))).not.toBe(0);
    }
    expect(readdirSync(dir).sort()).toEqual(['catalog.sqlite', 'members.json']);
    expect(run('verify')).toEqual({ verified: 3 });
    const db = new DatabaseSync(index);
    db.exec("UPDATE vectors SET sha256='incorrect' WHERE id=1");
    db.close();
    expect(spawnSync(process.execPath, [cli, 'verify', index, members]).status).not.toBe(0);
  });
});
