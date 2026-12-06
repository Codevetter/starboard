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
