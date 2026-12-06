// Keep each changed observation and one daily freshness point during flat periods.
// The primary key makes the latest observation a single indexed seek.
const RECORD_STAR_SNAPSHOT_SQL = `INSERT INTO repo_star_snapshots (repo_id, stargazers_count)
  SELECT ?, ?
  WHERE NOT EXISTS (
    SELECT 1 FROM (
      SELECT stargazers_count, captured_at FROM repo_star_snapshots
      WHERE repo_id = ? ORDER BY captured_at DESC LIMIT 1
    ) latest
    WHERE latest.stargazers_count = ? AND latest.captured_at >= date('now')
  )
  ON CONFLICT(repo_id, captured_at) DO UPDATE SET stargazers_count = excluded.stargazers_count`;

export function starSnapshotStatement(repoId: number, stars: number) {
  return { sql: RECORD_STAR_SNAPSHOT_SQL, args: [repoId, stars, repoId, stars] };
}

export const STAR_GROWTH_30D_SQL = `CASE
  WHEN EXISTS (SELECT 1 FROM repo_star_snapshots count_snapshots
        WHERE count_snapshots.repo_id = r.id
          AND count_snapshots.captured_at >= datetime('now', '-30 days') LIMIT 1 OFFSET 1)
  THEN
    (SELECT latest.stargazers_count FROM repo_star_snapshots latest
     WHERE latest.repo_id = r.id AND latest.captured_at >= datetime('now', '-30 days')
     ORDER BY latest.captured_at DESC LIMIT 1)
    -
    (SELECT earliest.stargazers_count FROM repo_star_snapshots earliest
     WHERE earliest.repo_id = r.id AND earliest.captured_at >= datetime('now', '-30 days')
     ORDER BY earliest.captured_at ASC LIMIT 1)
  ELSE NULL
END`;
