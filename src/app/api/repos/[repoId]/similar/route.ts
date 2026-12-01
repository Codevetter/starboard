import { type NextRequest, NextResponse } from 'next/server';

import { db } from '@/db';
import { auth } from '@/lib/auth';
import { chunkForD1 } from '@/lib/d1-limits';
import { mapRepoBaseRow } from '@/lib/repo-row-mapper';
import { repoVectors, type RepoVectorMatch } from '@/lib/repo-vectors';
import { knowledgePipelineEnabled } from '@/lib/knowledgebase';
import { ftsSearchQuery } from '@/lib/search';

const CANDIDATE_LIMIT = 100;
const DIST_MAX = 0.62;
const DEFAULT_LIMIT = 10;

function parseTopics(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((topic): topic is string => typeof topic === 'string')
      : [];
  } catch {
    return [];
  }
}

const WORD_SEPARATOR_RE = /[^a-z0-9+#]+/i;

function wordSet(value: string | null | undefined): Set<string> {
  return new Set(
    (value ?? '')
      .toLowerCase()
      .split(WORD_SEPARATOR_RE)
      .filter((word) => word.length >= 3)
  );
}

function similarRepo(row: Record<string, unknown>, similarity: number | null) {
  return {
    ...mapRepoBaseRow(row),
    updated_at: row.repo_updated_at as string | null,
    list_id: (row.list_id as number | null | undefined) ?? null,
    collection_ids: row.collection_ids ? JSON.parse(row.collection_ids as string) : [],
    tags: [],
    similarity,
  };
}

async function publicMetadataMatches(repoId: number, seed: Record<string, unknown>, limit: number) {
  const { hasPublishedRepositoryIdentity } = await import('@/lib/public-repository-catalog');
  if (
    typeof seed.full_name !== 'string' ||
    !hasPublishedRepositoryIdentity(repoId, seed.full_name)
  ) {
    return [];
  }
  const topics = parseTopics(seed.topics).join(' ');
  const description = typeof seed.description === 'string' ? seed.description : '';
  const query = ftsSearchQuery(`${topics} ${description}`.slice(0, 600));
  if (!query) return [];

  const result = await db.execute({
    sql: `SELECT r.id, r.name, r.full_name, r.owner_login, r.owner_avatar,
                 r.html_url, r.description, r.language, r.stargazers_count,
                 r.archived, r.topics, r.repo_updated_at
          FROM repos_fts
          JOIN repos r ON r.id = repos_fts.rowid
          WHERE repos_fts MATCH ? AND r.id != ? AND r.archived = 0
            AND r.stargazers_count >= 5000 AND length(trim(r.description)) >= 30
          ORDER BY bm25(repos_fts, 10.0, 14.0, 3.0, 1.5, 2.5), r.stargazers_count DESC, r.id
          LIMIT ?`,
    args: [query, repoId, CANDIDATE_LIMIT],
  });
  return result.rows
    .filter(
      (row) =>
        typeof row.full_name === 'string' &&
        hasPublishedRepositoryIdentity(row.id as number, row.full_name)
    )
    .slice(0, limit)
    .map((row) => similarRepo(row, null));
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ repoId: string }> }
) {
  const scope = request.nextUrl.searchParams.get('scope') || 'global'; // "user" | "global"
  const catalogOnly = request.nextUrl.searchParams.get('catalogOnly') === '1';
  if (catalogOnly && scope !== 'global') {
    return NextResponse.json(
      { error: 'Public catalog results require global scope' },
      { status: 400 }
    );
  }
  let userId: string | null = null;
  if (scope !== 'global') {
    try {
      userId = (await auth())?.user?.githubId ?? null;
    } catch {
      // Global similarity is public. Only the explicit user scope fails closed.
    }
  }

  const { repoId: rawId } = await params;
  const repoId = parseInt(rawId, 10);
  if (
    Number.isNaN(repoId) ||
    (catalogOnly && (repoId <= 0 || !Number.isSafeInteger(repoId) || String(repoId) !== rawId))
  ) {
    return NextResponse.json({ error: 'Invalid repo ID' }, { status: 400 });
  }

  const limitParam = request.nextUrl.searchParams.get('limit');
  const limit = Math.min(Math.max(parseInt(limitParam || '', 10) || DEFAULT_LIMIT, 1), 30);
  if (scope === 'user' && !userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    // 1. Confirm the relational vector metadata exists and load lightweight
    //    repository metadata for deterministic reranking.
    const seed = await db.execute({
      sql: `SELECT r.name,
                   r.full_name,
                   r.description,
                   r.language,
                   r.topics
            FROM repos r
            WHERE r.id = ? ${catalogOnly || knowledgePipelineEnabled() ? '' : 'AND EXISTS (SELECT 1 FROM repo_embeddings re WHERE re.repo_id = r.id)'}`,
      args: [repoId],
    });

    const seedRow = seed.rows[0];
    const publishedIdentity = catalogOnly
      ? (await import('@/lib/public-repository-catalog')).hasPublishedRepositoryIdentity
      : null;
    if (
      publishedIdentity &&
      (!seedRow ||
        typeof seedRow.full_name !== 'string' ||
        !publishedIdentity(repoId, seedRow.full_name))
    ) {
      return NextResponse.json(
        { error: 'Repository not found in public catalog' },
        { status: 404 }
      );
    }
    if (!seedRow) {
      return NextResponse.json({ similar: [], reason: 'no_embedding' });
    }

    const metadataFallback = async () =>
      NextResponse.json({
        similar: await publicMetadataMatches(repoId, seedRow, limit),
        reason: 'metadata_fallback',
      });

    // 2. ANN search through the project-owned Cloudflare Vectorize index.
    let vectorMatches: RepoVectorMatch[];
    try {
      vectorMatches = await repoVectors().queryByRepoId(repoId, CANDIDATE_LIMIT);
    } catch (error) {
      if (scope !== 'global') throw error;
      console.warn(
        'Similar repositories used public metadata because semantic lookup was unavailable'
      );
      return await metadataFallback();
    }
    const candidates = vectorMatches
      .filter((match) => match.repoId !== repoId && match.distance <= DIST_MAX)
      .map((match) => ({
        repo_id: match.repoId,
        dist: match.distance,
      }));

    if (candidates.length === 0) {
      return catalogOnly ? await metadataFallback() : NextResponse.json({ similar: [] });
    }

    // 3. Hydrate. Optionally restrict to user's own stars.
    const ids = candidates.map((c) => c.repo_id);
    const hydratedResults = await Promise.all(
      chunkForD1(ids, scope === 'global' ? 0 : 1).map((chunk) => {
        const placeholders = chunk.map(() => '?').join(', ');
        const sql =
          scope === 'global'
            ? `SELECT r.id, r.name, r.full_name, r.owner_login, r.owner_avatar,
                     r.html_url, r.description, r.language, r.stargazers_count,
                     r.archived, r.topics, r.repo_updated_at
               FROM repos r
               WHERE r.id IN (${placeholders})`
            : `SELECT r.id, r.name, r.full_name, r.owner_login, r.owner_avatar,
                     r.html_url, r.description, r.language, r.stargazers_count,
                     r.archived, r.topics, r.repo_updated_at,
                     ur.list_id,
                     COALESCE((
                       SELECT json_group_array(url.list_id)
                       FROM user_repo_lists url
                       WHERE url.user_id = ur.user_id AND url.repo_id = ur.repo_id
                     ), '[]') AS collection_ids
               FROM user_repos ur
               JOIN repos r ON r.id = ur.repo_id
               WHERE ur.user_id = ? AND r.id IN (${placeholders})`;
        return db.execute({ sql, args: scope === 'global' ? chunk : [userId!, ...chunk] });
      })
    );
    const hydratedRows = hydratedResults
      .flatMap((result) => result.rows)
      .filter(
        (row) =>
          !publishedIdentity ||
          (typeof row.full_name === 'string' && publishedIdentity(row.id as number, row.full_name))
      );
    if (catalogOnly && hydratedRows.length === 0) return await metadataFallback();

    // 4. Re-attach distance and rerank. Vector distance stays primary; shared
    // topics, language, and repo-description terms stabilize close semantic matches.
    const seedTopics = new Set(parseTopics(seedRow.topics));
    const seedWords = wordSet(
      `${seedRow.full_name as string} ${seedRow.description as string | null}`
    );
    const seedLanguage = (seedRow.language as string | null) ?? null;
    const distMap = new Map(candidates.map((c) => [c.repo_id, c.dist]));
    const repoMap = new Map(hydratedRows.map((r) => [r.id as number, r]));
    const ordered = ids
      .map((id) => repoMap.get(id))
      .filter((r): r is NonNullable<typeof r> => r != null)
      .map((row) => {
        const dist = distMap.get(row.id as number) ?? 1;
        const similarity = 1 - dist;
        const topics = parseTopics(row.topics);
        const sharedTopics = topics.filter((topic) => seedTopics.has(topic)).length;
        const candidateWords = wordSet(
          `${row.full_name as string} ${row.description as string | null}`
        );
        let sharedWords = 0;
        for (const word of candidateWords) {
          if (seedWords.has(word)) sharedWords++;
        }
        const languageBoost =
          seedLanguage && seedLanguage === (row.language as string | null) ? 0.03 : 0;
        const topicBoost = Math.min(sharedTopics * 0.035, 0.14);
        const wordBoost = Math.min(sharedWords * 0.008, 0.04);
        return {
          row,
          similarity,
          score: similarity + languageBoost + topicBoost + wordBoost,
        };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(({ row, similarity }) => similarRepo(row, similarity));

    return NextResponse.json(
      catalogOnly ? { similar: ordered, reason: 'semantic' } : { similar: ordered }
    );
  } catch (error) {
    console.error('Failed to fetch similar repos:', error);
    return NextResponse.json({ error: 'Failed to fetch similar repos' }, { status: 500 });
  }
}
