import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  execute: vi.fn(),
  published: vi.fn(),
  queryByRepoId: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ auth: mocks.auth }));
vi.mock('@/db', () => ({ db: { execute: mocks.execute } }));
vi.mock('@/lib/repo-vectors', () => ({
  repoVectors: () => ({ queryByRepoId: mocks.queryByRepoId }),
}));
vi.mock('@/lib/public-repository-catalog', () => ({
  hasPublishedRepositoryIdentity: mocks.published,
}));

import { GET } from '@/app/api/repos/[repoId]/similar/route';

describe('GET /api/repos/[repoId]/similar', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.auth.mockResolvedValue(null);
    mocks.queryByRepoId.mockResolvedValue([{ repoId: 2, distance: 0.2 }]);
    mocks.execute
      .mockResolvedValueOnce({
        rows: [
          {
            name: 'app',
            full_name: 'acme/app',
            description: 'A TypeScript commerce application',
            language: 'TypeScript',
            topics: '["commerce","nextjs"]',
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 2,
            name: 'store',
            full_name: 'peer/store',
            owner_login: 'peer',
            owner_avatar: 'https://example.com/peer.png',
            html_url: 'https://github.com/peer/store',
            description: 'A TypeScript commerce platform',
            language: 'TypeScript',
            stargazers_count: 12_000,
            archived: 0,
            topics: '["commerce"]',
            repo_updated_at: '2026-08-01T00:00:00Z',
          },
        ],
      });
  });

  it('serves global similarity to a guest', async () => {
    const response = await GET(
      new NextRequest('http://localhost/api/repos/1/similar?scope=global'),
      { params: Promise.resolve({ repoId: '1' }) }
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      similar: [{ id: 2, full_name: 'peer/store', similarity: 0.8 }],
    });
    expect(mocks.queryByRepoId).toHaveBeenCalledWith(1, 100);
    expect(mocks.auth).not.toHaveBeenCalled();
  });

  it('rejects a catalog-only seed before vector lookup when it is absent from the publication', async () => {
    mocks.published.mockReturnValue(false);
    const response = await GET(
      new NextRequest('http://localhost/api/repos/1/similar?catalogOnly=1'),
      { params: Promise.resolve({ repoId: '1' }) }
    );

    expect(response.status).toBe(404);
    expect(mocks.published).toHaveBeenCalledWith(1, 'acme/app');
    expect(mocks.queryByRepoId).not.toHaveBeenCalled();
    expect(mocks.auth).not.toHaveBeenCalled();
  });

  it('excludes unpublished vector matches from the catalog-only response', async () => {
    mocks.queryByRepoId.mockResolvedValueOnce([
      { repoId: 3, distance: 0.1 },
      { repoId: 2, distance: 0.2 },
    ]);
    mocks.published.mockImplementation((id: number) => id === 1 || id === 2);
    mocks.execute
      .mockReset()
      .mockResolvedValueOnce({
        rows: [{ name: 'app', full_name: 'acme/app', topics: '[]' }],
      })
      .mockResolvedValueOnce({
        rows: [
          { id: 3, full_name: 'fixture/unlisted' },
          { id: 2, name: 'store', full_name: 'peer/store', topics: '[]' },
        ],
      });
    const response = await GET(
      new NextRequest('http://localhost/api/repos/1/similar?catalogOnly=1'),
      { params: Promise.resolve({ repoId: '1' }) }
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      reason: 'semantic',
      similar: [{ id: 2, full_name: 'peer/store', similarity: 0.8 }],
    });
    expect(mocks.published).toHaveBeenCalledWith(3, 'fixture/unlisted');
    expect(mocks.auth).not.toHaveBeenCalled();
  });

  it.each(['0', '-1', '1suffix', '9007199254740992'])(
    'rejects noncanonical catalog-only repository ID %s before querying',
    async (repoId) => {
      const response = await GET(
        new NextRequest(`http://localhost/api/repos/${repoId}/similar?catalogOnly=1`),
        { params: Promise.resolve({ repoId }) }
      );

      expect(response.status).toBe(400);
      expect(mocks.execute).not.toHaveBeenCalled();
      expect(mocks.queryByRepoId).not.toHaveBeenCalled();
    }
  );

  it('rejects a private scope on the catalog-only route before reading session or data', async () => {
    const response = await GET(
      new NextRequest('http://localhost/api/repos/1/similar?catalogOnly=1&scope=user'),
      { params: Promise.resolve({ repoId: '1' }) }
    );

    expect(response.status).toBe(400);
    expect(mocks.auth).not.toHaveBeenCalled();
    expect(mocks.execute).not.toHaveBeenCalled();
  });

  it('fails closed when session lookup fails for explicit user scope', async () => {
    mocks.auth.mockRejectedValueOnce(new Error('Auth unavailable'));

    const response = await GET(new NextRequest('http://localhost/api/repos/1/similar?scope=user'), {
      params: Promise.resolve({ repoId: '1' }),
    });

    expect(response.status).toBe(401);
    expect(mocks.auth).toHaveBeenCalledTimes(1);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.queryByRepoId).not.toHaveBeenCalled();
  });

  it('preserves authenticated user-scope hydration', async () => {
    mocks.auth.mockResolvedValueOnce({ user: { githubId: 'owner-1' } });

    const response = await GET(new NextRequest('http://localhost/api/repos/1/similar?scope=user'), {
      params: Promise.resolve({ repoId: '1' }),
    });

    expect(response.status).toBe(200);
    expect(mocks.auth).toHaveBeenCalledTimes(1);
    expect(mocks.execute).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        sql: expect.stringContaining('FROM user_repos ur'),
        args: ['owner-1', 2],
      })
    );
    expect(await response.json()).toMatchObject({
      similar: [{ id: 2, full_name: 'peer/store', similarity: 0.8 }],
    });
  });

  it('does not resolve an unused session for the default global scope', async () => {
    const response = await GET(new NextRequest('http://localhost/api/repos/1/similar'), {
      params: Promise.resolve({ repoId: '1' }),
    });

    expect(response.status).toBe(200);
    expect(mocks.auth).not.toHaveBeenCalled();
  });

  it.each(['', '?catalogOnly=1'])(
    'returns only admitted public metadata when vectors fail (%s)',
    async (query) => {
      vi.spyOn(console, 'warn').mockImplementationOnce(() => undefined);
      mocks.queryByRepoId.mockRejectedValueOnce(new Error('Vector lookup unavailable'));
      mocks.published.mockImplementation(
        (id, name) => (id === 1 && name === 'acme/app') || (id === 2 && name === 'peer/store')
      );
      mocks.execute
        .mockReset()
        .mockResolvedValueOnce({
          rows: [
            {
              full_name: 'acme/app',
              description: 'A TypeScript commerce application',
              topics: '["commerce"]',
            },
          ],
        })
        .mockResolvedValueOnce({
          rows: [
            {
              id: 2,
              full_name: 'peer/store',
              name: 'store',
              stargazers_count: 12_000,
              topics: '[]',
            },
            {
              id: 2,
              full_name: 'different/store',
              name: 'store',
              stargazers_count: 12_000,
              topics: '[]',
            },
          ],
        });
      const response = await GET(new NextRequest(`http://localhost/api/repos/1/similar${query}`), {
        params: Promise.resolve({ repoId: '1' }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        reason: 'metadata_fallback',
        similar: [{ id: 2, full_name: 'peer/store', similarity: null }],
      });
      expect(mocks.execute).toHaveBeenNthCalledWith(2, {
        sql: expect.stringContaining('repos_fts MATCH ?'),
        args: [expect.stringContaining('commerce'), 1, 100],
      });
      expect(mocks.published).toHaveBeenCalledWith(2, 'different/store');
      expect(mocks.auth).not.toHaveBeenCalled();
    }
  );

  it.each([false, true])(
    'uses public metadata when there are no eligible semantic matches (unlisted matches: %s)',
    async (unlistedMatches) => {
      mocks.published.mockImplementation((id: number) => id === 1 || id === 2);
      mocks.queryByRepoId.mockResolvedValueOnce(
        unlistedMatches ? [{ repoId: 3, distance: 0.2 }] : []
      );
      mocks.execute.mockReset().mockResolvedValueOnce({
        rows: [
          { full_name: 'acme/app', description: 'TypeScript commerce software', topics: '[]' },
        ],
      });
      if (unlistedMatches) {
        mocks.execute.mockResolvedValueOnce({ rows: [{ id: 3, full_name: 'fixture/unlisted' }] });
      }
      mocks.execute.mockResolvedValueOnce({
        rows: [
          { id: 2, full_name: 'peer/store', name: 'store', topics: '[]' },
          { id: 3, full_name: 'fixture/unlisted', topics: '[]' },
        ],
      });
      const response = await GET(
        new NextRequest('http://localhost/api/repos/1/similar?catalogOnly=1'),
        { params: Promise.resolve({ repoId: '1' }) }
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        reason: 'metadata_fallback',
        similar: [{ id: 2, full_name: 'peer/store', similarity: null }],
      });
      expect(mocks.execute).toHaveBeenNthCalledWith(1, {
        sql: expect.not.stringContaining('repo_embeddings'),
        args: [1],
      });
      expect(mocks.execute).toHaveBeenLastCalledWith({
        sql: expect.stringContaining('repos_fts MATCH ?'),
        args: [expect.any(String), 1, 100],
      });
      expect(mocks.auth).not.toHaveBeenCalled();
    }
  );

  it('never searches public metadata for an unadmitted seed', async () => {
    vi.spyOn(console, 'warn').mockImplementationOnce(() => undefined);
    mocks.queryByRepoId.mockRejectedValueOnce(new Error('Vector lookup unavailable'));
    mocks.published.mockReturnValue(false);
    const response = await GET(new NextRequest('http://localhost/api/repos/1/similar'), {
      params: Promise.resolve({ repoId: '1' }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ reason: 'metadata_fallback', similar: [] });
    expect(mocks.execute).toHaveBeenCalledTimes(1);
  });

  it('does not replace private user results with global metadata', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => undefined);
    mocks.auth.mockResolvedValueOnce({ user: { githubId: 'owner-1' } });
    mocks.queryByRepoId.mockRejectedValueOnce(new Error('Vector lookup unavailable'));
    const response = await GET(new NextRequest('http://localhost/api/repos/1/similar?scope=user'), {
      params: Promise.resolve({ repoId: '1' }),
    });
    expect(response.status).toBe(500);
    expect(mocks.published).not.toHaveBeenCalled();
    expect(mocks.execute).toHaveBeenCalledTimes(1);
  });
});
