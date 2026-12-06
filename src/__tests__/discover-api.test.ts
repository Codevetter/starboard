import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  embed: vi.fn(),
  execute: vi.fn(),
  batch: vi.fn(),
  vectorQuery: vi.fn(),
  reserveVectorQuery: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ auth: mocks.auth }));
vi.mock('@/db', () => ({
  db: {
    execute: mocks.execute,
    batch: mocks.batch,
  },
}));
vi.mock('@/lib/embeddings', () => ({ generateEmbeddings: mocks.embed }));
vi.mock('@/lib/repo-vectors', () => ({
  repoVectors: () => ({ query: mocks.vectorQuery, reserveQuery: mocks.reserveVectorQuery }),
}));

import { GET } from '@/app/api/discover/route';

describe('GET /api/discover', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.execute.mockReset();
    mocks.auth.mockResolvedValue({ user: { githubId: 'user-1' } });
    mocks.embed.mockResolvedValue([[0.1, 0.2]]);
    mocks.vectorQuery.mockResolvedValue([]);
    mocks.reserveVectorQuery.mockResolvedValue(Symbol('admission'));
    mocks.execute.mockResolvedValue({
      rows: [
        {
          id: 1,
          name: 'example',
          full_name: 'fleet/example',
          owner_login: 'fleet',
          owner_avatar: 'https://example.com/avatar.png',
          html_url: 'https://github.com/fleet/example',
          description: 'Example repository',
          language: 'TypeScript',
          stargazers_count: 9000,
          archived: 0,
          topics: '["react"]',
          repo_created_at: '2026-01-01T00:00:00Z',
          repo_updated_at: '2026-07-01T00:00:00Z',
          list_id: null,
          collection_ids: '[]',
          notes: null,
          starred_at: null,
          is_starred: 0,
          is_saved: 0,
          star_growth_30d: 250,
        },
      ],
    });
    mocks.execute.mockResolvedValueOnce({ rows: [{ ids: '[1]' }] });
    mocks.batch.mockResolvedValue([
      { rows: [{ total: 1 }] },
      { rows: [['TypeScript', 1]] },
      { rows: [] },
      { rows: [{ tool_key: 'react', tool_name: 'React', count: 1 }] },
    ]);
  });

  it('applies growth ordering and detected-tool facets without network work', async () => {
    const response = await GET(
      new NextRequest('http://localhost/api/discover?sort=growth&tool=react')
    );

    expect(response.status).toBe(200);
    const mainQuery = mocks.execute.mock.calls[1]?.[0] as { sql: string; args: unknown[] };
    expect(mainQuery.sql).toContain('star_growth_30d DESC');
    expect(mainQuery.sql).toMatch(
      /EXISTS \(SELECT 1 FROM repo_star_snapshots[\s\S]*?LIMIT 1 OFFSET 1\)/
    );
    expect(mainQuery.sql).toContain('repo_tools selected_tools');
    expect(mainQuery.args).toContain(JSON.stringify(['react']));

    const payload = (await response.json()) as {
      repos: Array<{ star_growth_30d: number }>;
      facets: { tools: Array<{ key: string; name: string; count: number }> };
    };
    expect(payload.repos[0].star_growth_30d).toBe(250);
    expect(payload.facets.tools).toEqual([{ key: 'react', name: 'React', count: 1 }]);
  });

  it.each([
    ['stars', 'r.stargazers_count ASC'],
    ['name', 'r.name DESC'],
    ['updated', 'r.repo_updated_at ASC, r.stargazers_count ASC'],
    ['growth', 'star_growth_30d IS NULL, star_growth_30d ASC'],
  ])('reverses %s across the whole paginated catalog', async (sort, expectedOrder) => {
    await GET(new NextRequest(`http://localhost/api/discover?sort=${sort}&reverse=true&offset=50`));
    const mainQuery = mocks.execute.mock.calls[1]?.[0] as { sql: string; args: unknown[] };
    expect(mainQuery.sql).toContain(expectedOrder);
    expect(mainQuery.sql).toContain('r.id DESC');
    expect(mainQuery.args).toContain(50);
  });

  it('serves the public corpus to guests with null personalized state', async () => {
    mocks.auth.mockResolvedValueOnce(null);

    const response = await GET(new NextRequest('http://localhost/api/discover'));

    expect(response.status).toBe(200);
    const mainQuery = mocks.execute.mock.calls[1]?.[0] as { sql: string; args: unknown[] };
    expect(mainQuery.args.slice(0, 2)).toEqual([null, null]);

    const batchedQueries = mocks.batch.mock.calls[0]?.[0] as Array<{
      sql: string;
      args: unknown[];
    }>;
    expect(batchedQueries[2].sql).not.toContain('user_lists');
    expect(batchedQueries[2].args).toEqual([]);
  });

  it('serves the public corpus when the optional auth session is unavailable', async () => {
    mocks.auth.mockRejectedValueOnce(new Error('Auth session unavailable'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const response = await GET(new NextRequest('http://localhost/api/discover'));

    expect(response.status).toBe(200);
    const mainQuery = mocks.execute.mock.calls[1]?.[0] as { sql: string; args: unknown[] };
    expect(mainQuery.args.slice(0, 2)).toEqual([null, null]);
    expect(warn).toHaveBeenCalledWith('Discover auth unavailable; serving guest response');

    warn.mockRestore();
  });

  it('rejects guest collection filters before querying personalized state', async () => {
    mocks.auth.mockResolvedValueOnce(null);

    const response = await GET(new NextRequest('http://localhost/api/discover?list_id=42'));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: 'Authentication required for list filters',
    });
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.batch).not.toHaveBeenCalled();
  });

  it('fuses semantic candidates ahead of lexical-only matches for relevance search', async () => {
    mocks.vectorQuery.mockResolvedValue([{ repoId: 2, distance: 0.2 }]);

    const response = await GET(
      new NextRequest('http://localhost/api/discover?q=vector%20database&sort=relevance')
    );

    expect(response.status).toBe(200);
    expect(mocks.reserveVectorQuery).toHaveBeenCalledBefore(mocks.embed);
    expect(mocks.embed).toHaveBeenCalledWith(['vector database vector database']);
    expect(mocks.vectorQuery).toHaveBeenCalledWith(
      [0.1, 0.2],
      expect.any(Number),
      expect.any(Symbol)
    );
    const mainQuery = mocks.execute.mock.calls[2]?.[0] as { sql: string; args: unknown[] };
    expect(mainQuery.sql).toContain('CASE r.id WHEN 2 THEN 0 WHEN 1 THEN 1');
    expect(mainQuery.args).toContain(JSON.stringify([2, 1]));
  });

  it('does not generate a semantic embedding when Vectorize budget preflight is denied', async () => {
    mocks.reserveVectorQuery.mockRejectedValueOnce(new Error('Vectorize budget unavailable'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const response = await GET(new NextRequest('http://localhost/api/discover?q=database'));

    expect(response.status).toBe(200);
    expect(mocks.reserveVectorQuery).toHaveBeenCalledTimes(1);
    expect(mocks.embed).not.toHaveBeenCalled();
    expect(mocks.vectorQuery).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('degrades to lexical Discover results when semantic retrieval fails', async () => {
    mocks.embed.mockRejectedValueOnce(new Error('AI unavailable'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const response = await GET(new NextRequest('http://localhost/api/discover?q=database'));

    expect(response.status).toBe(200);
    const mainQuery = mocks.execute.mock.calls[2]?.[0] as { sql: string; args: unknown[] };
    expect(mainQuery.args).toContain(JSON.stringify([1]));
    expect(warn).toHaveBeenCalledWith(
      'Discover semantic retrieval unavailable; using lexical search',
      expect.any(Error)
    );
    warn.mockRestore();
  });

  // Regression guard: the eligibility filter must use the index-friendly
  // UNION form, not the OR EXISTS correlated subquery that forced
  // O(|repos| × |user_repos|) row reads per request (the 500M-row burn).
  // See scripts/enrich-tools.ts loadPending for the same pattern.
  //
  // It must also be resolved exactly once per request (resolveEligibleRepoIds),
  // not re-run inline in every downstream query — the earlier inline form
  // repeated the UNION/dedupe across up to six statements per request.
  it('uses an index-friendly eligibility filter (no OR EXISTS anti-pattern)', async () => {
    await GET(new NextRequest('http://localhost/api/discover'));

    const calls = mocks.execute.mock.calls.map((call) => {
      const arg = call[0];
      return typeof arg === 'string' ? arg : (arg as { sql: string }).sql;
    });
    expect(calls[0]).toMatch(/SELECT json_group_array\(id\) AS ids FROM \(SELECT/i);
    const allSql = calls.join('\n');
    const unionOccurrences = allSql.match(/UNION\s+SELECT[\s\S]*?user_repos/gi) ?? [];

    expect(allSql).not.toMatch(/OR\s+EXISTS\s*\(/i);
    expect(unionOccurrences).toHaveLength(1);

    const firstBatchCall = mocks.batch.mock.calls[0]?.[0] as
      | Array<{ sql: string; args: unknown[] }>
      | undefined;
    const batchedQueries = (firstBatchCall ?? []).map((q) => q.sql);
    for (const sql of [...calls.slice(1), ...batchedQueries]) {
      expect(sql).toMatch(/IN\s*\(\s*SELECT\s+CAST\(value AS INTEGER\)\s+FROM\s+json_each/i);
    }
  });
});
