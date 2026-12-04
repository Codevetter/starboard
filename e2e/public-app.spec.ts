import { expect, type Page, test } from '@playwright/test';
import { encode } from 'next-auth/jwt';

const repo = {
  id: 1,
  name: 'starboard',
  full_name: 'codevetter/starboard',
  owner_login: 'codevetter',
  owner_avatar: 'https://avatars.githubusercontent.com/u/1?v=4',
  owner: { login: 'codevetter', avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4' },
  html_url: 'https://github.com/codevetter/starboard',
  description: 'Project-aware open-source discovery and tool intelligence.',
  language: 'TypeScript',
  stargazers_count: 12_500,
  archived: false,
  topics: ['github', 'discovery'],
  repo_created_at: '2026-01-01T00:00:00Z',
  repo_updated_at: '2026-08-01T00:00:00Z',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-08-01T00:00:00Z',
  list_id: null,
  collection_ids: [],
  tags: [],
  notes: null,
  starred_at: null,
  is_starred: false,
  is_saved: false,
  star_growth_30d: 420,
};

async function mockGuestSession(page: Page) {
  await page.route('**/api/auth/session', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: 'null' })
  );
}

test.beforeEach(async ({ page }, testInfo) => {
  await mockGuestSession(page);
  // Browser fixtures must not send analytics or depend on third-party availability.
  await page.route(/^https:\/\/[^/]*\.posthog\.com\//, (route) =>
    route.fulfill({
      contentType:
        route.request().resourceType() === 'script' ? 'text/javascript' : 'application/json',
      body: route.request().resourceType() === 'script' ? '' : '{}',
      headers: {
        'access-control-allow-origin': new URL(testInfo.project.use.baseURL as string).origin,
        'access-control-allow-credentials': 'true',
      },
    })
  );
});

test('uncataloged public repository HTML and Markdown return noindex 404', async ({ request }) => {
  const headers = { 'User-Agent': 'Googlebot' };
  const path = '/explore/starboard-publication-check/missing-20261108';
  const html = await request.get(path, { headers });
  expect(html.status()).toBe(404);
  const body = await html.text();
  expect(body).toContain('name="robots" content="noindex"');
  expect(body).not.toContain('rel="canonical"');
  const markdown = await request.get(`/api/md${path}`, { headers });
  expect(markdown.status()).toBe(404);
  expect(markdown.headers()['x-robots-tag']).toContain('noindex');
});

test('public repository catalog links eligible source pages and matching sitemap URLs', async ({
  page,
  request,
}, testInfo) => {
  const catalog = await request.get('/explore');
  expect(catalog.status()).toBe(200);
  const html = await catalog.text();
  expect(html).toContain('href="/explore/00-Evan/shattered-pixel-dungeon"');
  expect(html).toContain('href="/explore?page=2"');
  expect(html).not.toContain('href="/explore/acme/repo-0"');
  const sitemap = await request.get('/sitemaps/repositories/0.xml');
  expect(sitemap.status()).toBe(200);
  expect(sitemap.headers()['content-type']).toContain('application/xml');
  const xml = await sitemap.text();
  expect(xml).toContain(
    '<loc>https://starboard.codevetter.com/explore/00-Evan/shattered-pixel-dungeon</loc>'
  );
  expect(xml).not.toContain('acme/repo-0');
  expect((await request.get('/sitemaps/repositories/99999.xml')).status()).toBe(404);
  expect((await request.get('/explore?page=999999')).status()).toBe(404);
  expect(await (await request.get('/robots.txt')).text()).toContain(
    'Sitemap: https://starboard.codevetter.com/repository-sitemap.xml'
  );
  const markdown = await request.get('/explore.md');
  expect(markdown.status()).toBe(200);
  expect(await markdown.text()).toContain('00-Evan/shattered-pixel-dungeon');

  await page.goto('/explore');
  await expect(page.getByRole('heading', { name: 'Popular repositories, A–Z' })).toBeVisible();
  await expect(
    page.getByRole('link', { name: '00-Evan/shattered-pixel-dungeon', exact: true })
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await page.screenshot({ path: testInfo.outputPath('public-catalog.png'), fullPage: true });
  await page.getByRole('link', { name: 'Next →', exact: true }).click();
  await expect(page).toHaveURL(/\/explore\?page=2$/);
  await expect(page.getByRole('link', { name: '← Previous', exact: true })).toBeVisible();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    'href',
    'https://starboard.codevetter.com/explore?page=2'
  );

  const entity = await request.get('/explore/react/react', {
    headers: { 'User-Agent': 'Googlebot' },
  });
  expect(entity.status()).toBe(200);
  const entityHtml = await entity.text();
  expect(entityHtml).toContain('The library for web and native user interfaces.');
  expect(entityHtml).toContain('package.json');
  await page.goto('/explore/react/react');
  await expect(page.getByRole('heading', { name: 'react', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Detected tools' })).toBeVisible();
  await page.getByRole('heading', { name: 'Detected tools' }).scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await page.screenshot({
    path: testInfo.outputPath('public-repository-evidence.png'),
    fullPage: true,
  });
});

test('repository evidence loads when viewed and its links navigate on demand', async ({ page }) => {
  const details = new Set<string>();
  const prefetched: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    const endpoint = pathname.match(/^\/api\/repos\/10270250\/(similar|tools|star-history)$/);
    if (endpoint) details.add(endpoint[1]);
    if (
      request.headers().rsc === '1' &&
      (pathname === '/discover' || pathname === '/login' || pathname.startsWith('/tools/'))
    ) {
      prefetched.push(pathname);
    }
  });
  await page.addInitScript(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  });
  await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === '/api/repos/lookup'),
    page.goto('/explore/react/react'),
  ]);
  const evidence = page.getByRole('heading', { name: 'Detected tools' });
  await evidence.scrollIntoViewIfNeeded();
  // Let the existing 450 ms hydration delay pass while the tab is backgrounded.
  await page.waitForTimeout(750);
  expect([...details]).toEqual([]);
  expect(prefetched).toEqual([]);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => [...details].sort()).toEqual(['similar', 'star-history', 'tools']);
  expect(prefetched).toEqual([]);
  await page.getByRole('link', { name: 'Back to Discover' }).click();
  await expect(page).toHaveURL(/\/discover$/);
  await page.getByRole('link', { name: 'Connect GitHub', exact: true }).first().click();
  await expect(page).toHaveURL(/\/login(?:\?|$)/);
  await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeVisible();
});

test('protected HTML is private and contains no serialized session credentials', async ({
  request,
  page,
}) => {
  const projects = await request.get('/projects', { maxRedirects: 0 });
  const projectsHtml = await projects.text();
  // Next.js may serve a private app shell before completing browser navigation.
  expect([200, 302, 303, 307, 308]).toContain(projects.status());
  if (projects.status() !== 200) {
    expect(projects.headers().location).toContain('/login?callbackUrl=%2Fprojects');
  }
  expect(projects.headers()['cache-control']).toContain('private');
  expect(projects.headers()['cache-control']).toContain('no-store');
  expect(projectsHtml).not.toContain('accessToken');

  await page.goto('/projects');
  await expect(page).toHaveURL(/\/login\?callbackUrl=%2Fprojects/);
  await expect(page.getByRole('heading', { name: 'Continue to Starboard' })).toBeVisible();

  const login = await request.get('/login');
  expect(login.headers()['cache-control']).toContain('private');
  expect(login.headers()['cache-control']).toContain('no-store');
  expect(await login.text()).not.toContain('accessToken');
});

test('Discover keeps the first search request alive and shows matching repositories', async ({
  page,
}) => {
  await page.route('**/discover/data**', (route) =>
    route.fulfill({
      json: {
        repos: [repo],
        total: 1,
        facets: {
          languages: [['TypeScript', 1]],
          lists: [],
          tags: [],
          tools: [{ key: 'nextjs', name: 'Next.js', count: 1 }],
        },
        minStars: 5000,
      },
    })
  );

  await page.goto('/discover');
  await page.getByPlaceholder('Search repos...').fill('tool intelligence');

  await expect(page.getByRole('link', { name: /codevetter\/starboard/i })).toBeVisible();
  await expect(page.getByText(/couldn't load discover results/i)).toHaveCount(0);
  await expect(page).toHaveURL(/q=tool\+intelligence|q=tool%20intelligence/);

  if ((page.viewportSize()?.width ?? 0) >= 1024) {
    const repositoryCount = page.getByRole('button', {
      name: /how discover selects repositories/i,
    });
    await repositoryCount.hover();
    await expect(
      page.getByText(/discover includes public github repositories at 5,000\+ stars/i)
    ).toBeVisible();
    await expect(page.getByRole('tooltip')).toContainText(
      'plus public repositories starred by Starboard users'
    );
  }
});

test('Discover reverses sorting and restores its default order', async ({ page }) => {
  await page.route('**/discover/data**', (route) => {
    const reversed = new URL(route.request().url()).searchParams.get('reverse') === 'true';
    const repos = [
      {
        ...repo,
        id: 1,
        name: 'high',
        full_name: 'acme/high',
        owner: { ...repo.owner, login: 'acme' },
        stargazers_count: 20_000,
      },
      {
        ...repo,
        id: 2,
        name: 'low',
        full_name: 'acme/low',
        owner: { ...repo.owner, login: 'acme' },
        stargazers_count: 5_000,
      },
    ];
    return route.fulfill({
      json: {
        repos: reversed ? repos.reverse() : repos,
        total: 2,
        facets: { languages: [], lists: [], tags: [], tools: [] },
        minStars: 5000,
      },
    });
  });
  await page.goto('/discover');
  await page.getByPlaceholder('Search repos...').fill('sort-fixture');
  const sort = page.getByRole('button', { name: /^Sort repositories:/ });
  await sort.click();
  await page.getByRole('menuitem', { name: 'Stars', exact: true }).click();
  const results = page.getByRole('region', { name: 'Repository results' });
  await expect(results.getByRole('link', { name: /^acme\// }).first()).toHaveText(/high/);
  await sort.click();
  await page.getByRole('menuitem', { name: 'Reverse order' }).click();
  await expect(page).toHaveURL(/reverse=true/);
  await expect(results.getByRole('link', { name: /^acme\// }).first()).toHaveText(/low/);
  await sort.click();
  await page.getByRole('menuitem', { name: 'Reverse order' }).click();
  await expect(page).not.toHaveURL(/reverse=true/);
  await expect(results.getByRole('link', { name: /^acme\// }).first()).toHaveText(/high/);
  await expect(page.getByRole('link', { name: 'Catalog updates', exact: true })).toBeVisible();
});

test('loaded repositories stay visible during fast upward scrolling', async ({
  page,
}, testInfo) => {
  await page.route('**/discover/data**', (route) =>
    route.fulfill({
      json: {
        repos: Array.from({ length: 500 }, (_, index) => ({
          ...repo,
          id: index + 1,
          name: `repo-${index}`,
          full_name: `acme/repo-${index}`,
          owner: { ...repo.owner, login: 'acme' },
          description: 'Repository description with different card heights. '.repeat(
            (index % 4) + 1
          ),
        })),
        total: 500,
        facets: { languages: [], lists: [], tags: [], tools: [] },
        minStars: 5000,
      },
    })
  );
  await page.goto('/discover');
  await page.getByPlaceholder('Search repos...').fill('scroll-fixture');
  const results = page.getByRole('region', { name: 'Repository results' });
  await expect(results.getByRole('link', { name: 'acme/repo-0', exact: true })).toBeVisible();
  for (const mode of testInfo.project.name === 'desktop' ? ['grid', 'list'] : ['grid']) {
    if (mode === 'list') await page.getByRole('radio', { name: 'List view' }).click();
    for (const position of [18_000, 25_000, 12_000, 5_000, 0]) {
      await results.evaluate((element, scrollTop) => {
        element.scrollTop = scrollTop;
      }, position);
      await expect
        .poll(
          () =>
            results.evaluate((element) => {
              const viewport = element.getBoundingClientRect();
              return Array.from(element.querySelectorAll('a[href^="/explore/"]')).some((link) => {
                const rect = link.getBoundingClientRect();
                return rect.bottom > viewport.top && rect.top < viewport.bottom;
              });
            }),
          { timeout: 5000 }
        )
        .toBe(true);
    }
    await expect(results.getByRole('link', { name: 'acme/repo-0', exact: true })).toBeVisible();
  }
});

test('GitHub picker finds a project and connects the selected repository', async ({
  page,
  context,
}, testInfo) => {
  const token = await encode({
    secret: 'starboard-browser-test-secret-at-least-32-characters',
    salt: 'authjs.session-token',
    token: { sub: 'fixture-user', githubId: 'fixture-user', name: 'Fixture user' },
  });
  await context.addCookies([
    { name: 'authjs.session-token', value: token, url: testInfo.project.use.baseURL as string },
  ]);
  await page.route('**/api/auth/session', (route) =>
    route.fulfill({
      json: {
        user: { name: 'Fixture user', githubId: 'fixture-user' },
        expires: '2099-01-01T00:00:00Z',
      },
    })
  );
  const project = {
    id: 152,
    name: 'performancedaddy',
    fullName: 'acme/performancedaddy',
    ownerLogin: 'acme',
    language: 'Swift',
    topics: ['macos'],
    tools: [],
    description: 'Investigate performance on your Mac.',
    htmlUrl: 'https://github.com/acme/performancedaddy',
  };
  await page.route('**/api/projects', (route) => route.fulfill({ json: { projects: [] } }));
  await page.route('**/api/projects/152/recommendations?**', (route) =>
    route.fulfill({
      json: {
        project,
        similarProjects: [],
        recommendedTools: [],
        fallback: false,
        retrieval: {
          mode: 'structured',
          candidateCount: 0,
          semanticCandidates: 0,
          lexicalCandidates: 0,
          structuredCandidates: 0,
        },
      },
    })
  );
  await page.route('**/api/github/projects', (route) =>
    route.fulfill({
      json: {
        repositories: [
          ...Array.from({ length: 151 }, (_, index) => ({
            ...project,
            id: index + 1,
            name: `repo-${index}`,
            fullName: `acme/repo-${index}`,
          })),
          project,
        ],
        orgAccessUrl: null,
      },
    })
  );
  await page.goto('/projects');
  if ((page.viewportSize()?.width ?? 0) < 768)
    await page.getByRole('button', { name: 'Toggle sidebar' }).click();
  await page.getByRole('button', { name: 'Choose from GitHub' }).click();
  const picker = page.getByRole('dialog', { name: 'Choose a GitHub project' });
  await picker
    .getByRole('textbox', { name: 'Search public GitHub repositories' })
    .fill('performancedaddy');
  await expect(picker.getByRole('option')).toHaveCount(1);
  await expect(picker.getByRole('option')).toContainText('performancedaddy');
  if (!process.env.CI && testInfo.project.name === 'desktop') {
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.screenshot({ path: `.fleet-local/evidence/picker-${width}.png` });
    }
  }
  await picker.getByRole('option').click();
  await expect(page.getByRole('textbox', { name: 'Public GitHub repository' })).toHaveValue(
    project.fullName
  );
  const connectRequest = page.waitForRequest(
    (request) => request.url().endsWith('/api/projects') && request.method() === 'POST'
  );
  await page.route('**/api/projects', (route) =>
    route.fulfill({
      json: route.request().method() === 'POST' ? { project } : { projects: [project] },
    })
  );
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  expect((await connectRequest).postDataJSON()).toEqual({
    repository: project.fullName,
    source: 'picker',
  });
  await expect(page).toHaveURL(/\/projects\/152/);
});

test('Discover constrains unusually long repository metadata inside each card', async ({
  page,
}, testInfo) => {
  const longName = `acme/${'repository-with-a-very-long-name-'.repeat(5)}`;
  await page.route('**/discover/data**', (route) =>
    route.fulfill({
      json: {
        repos: [
          {
            ...repo,
            id: 99,
            name: longName.slice('acme/'.length),
            full_name: longName,
            owner_login: 'acme',
            owner: { login: 'acme', avatar_url: repo.owner.avatar_url },
            description: 'A long description '.repeat(30),
            topics: ['extremely-long-repository-topic-name', 'another-unusually-long-topic-name'],
          },
        ],
        total: 1,
        facets: { languages: [], lists: [], tags: [], tools: [] },
        minStars: 5000,
      },
    })
  );

  await page.goto('/discover');
  await page.getByPlaceholder('Search repos...').fill('long-content-fixture');
  const repositoryLink = page.getByRole('link', { name: longName });
  await expect(repositoryLink).toBeVisible();
  await expect(repositoryLink).toHaveAttribute('title', longName);

  const bounds = await repositoryLink.evaluate((link) => {
    const card = link.closest('.group');
    const linkRect = link.getBoundingClientRect();
    const cardRect = card?.getBoundingClientRect();
    return {
      isTruncated: link.scrollWidth > link.clientWidth,
      linkRight: linkRect.right,
      cardRight: cardRect?.right ?? 0,
      pageOverflows: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  });

  expect(bounds.isTruncated).toBe(true);
  expect(bounds.linkRight).toBeLessThanOrEqual(bounds.cardRight);
  expect(bounds.pageOverflows).toBe(false);

  if (!process.env.CI && testInfo.project.name === 'desktop') {
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(150);
      await page.screenshot({
        path: `.fleet-local/evidence/discovery-entry-clarity/after-discover-${width}.png`,
      });
    }
  }
});

test('tool intelligence renders one bounded page and loads more on demand', async ({
  page,
}, testInfo) => {
  await page.route('**/api/tools?**', async (route) => {
    const url = new URL(route.request().url());
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const count = offset === 0 ? 48 : 1;
    const repos = Array.from({ length: count }, (_, index) => {
      const id = offset + index + 1;
      return {
        ...repo,
        id,
        name: `repo-${id}`,
        full_name: `acme/repo-${id}`,
        html_url: `https://github.com/acme/repo-${id}`,
        tool: {
          toolKey: 'vitest',
          toolName: 'Vitest',
          category: 'testing',
          url: 'https://vitest.dev',
          confidence: 96,
          sources: ['package.json'],
        },
      };
    });
    await route.fulfill({
      json: {
        scope: 'discover',
        disclaimer: 'Detections come from repository manifests and may need verification.',
        tool: {
          toolKey: 'vitest',
          toolName: 'Vitest',
          category: 'testing',
          url: 'https://vitest.dev',
          repoCount: 49,
          avgConfidence: 96,
          maxConfidence: 100,
        },
        repos,
        page: { offset, limit: 48, hasMore: offset === 0 },
      },
    });
  });

  await page.goto('/tools/vitest');
  await expect(page.getByRole('heading', { name: 'Vitest', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'How Tool Intelligence works' })).toBeVisible();
  const mobileFilters = (page.viewportSize()?.width ?? 0) < 768;
  if (mobileFilters) await page.getByRole('button', { name: 'Toggle sidebar' }).click();
  const toolFilters = mobileFilters
    ? page.getByRole('dialog', { name: 'Tool filters' })
    : page.getByRole('complementary');
  await expect(toolFilters.getByRole('button', { name: 'Popular tools' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(
    toolFilters.getByText(
      /tools detected across public catalog repositories with at least 10,000 stars/i
    )
  ).toBeVisible();
  if (mobileFilters) await toolFilters.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByText(/combined does not double-count overlaps/i)).toBeVisible();
  await expect(page.getByText('Showing 48 of 49 matching repositories.')).toBeVisible();
  await expect(page.getByRole('link', { name: /^acme\/repo-/ })).toHaveCount(48);

  if (!process.env.CI && testInfo.project.name === 'desktop') {
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: `.fleet-local/evidence/tools-${width}.png`,
      });
    }
  }

  await page.getByRole('button', { name: 'Load 48 more' }).click();
  await expect(page.getByText('Showing 49 of 49 matching repositories.')).toBeVisible();
  await expect(page.getByRole('link', { name: /^acme\/repo-/ })).toHaveCount(49);
});

test('repository intelligence labels a metadata match without a similarity percentage', async ({
  page,
}) => {
  await page.route('**/api/repos/lookup?**', (route) => route.fulfill({ json: { repo } }));
  await page.route('**/api/repos/1/similar?**', (route) =>
    route.fulfill({
      json: {
        reason: 'metadata_fallback',
        similar: [
          {
            ...repo,
            id: 11002,
            name: 'peer',
            full_name: 'acme/peer',
            owner: { ...repo.owner, login: 'acme' },
            html_url: 'https://github.com/acme/peer',
            similarity: null,
          },
        ],
      },
    })
  );
  await page.goto('/explore/codevetter/starboard');
  const match = page.getByRole('link', { name: /acme\/peer/ });
  await expect(match.getByText('Metadata match', { exact: true })).toBeVisible();
  await expect(match.getByText('0%', { exact: true })).toHaveCount(0);
});

test('repository intelligence reuses the app shell and omits discussion controls', async ({
  page,
}, testInfo) => {
  await page.route('**/api/repos/lookup?**', (route) => route.fulfill({ json: { repo } }));
  await page.route('**/api/repos/1/similar?**', (route) =>
    route.fulfill({
      json: {
        similar: [
          {
            ...repo,
            id: 2,
            name: 'peer',
            full_name: 'acme/peer',
            html_url: 'https://github.com/acme/peer',
            similarity: 0.88,
          },
        ],
      },
    })
  );
  await page.route('**/api/repos/1/tools', (route) =>
    route.fulfill({
      json: {
        disclaimer: 'Manifest evidence',
        tools: [
          {
            toolKey: 'vitest',
            toolName: 'Vitest',
            category: 'testing',
            url: 'https://vitest.dev',
            confidence: 96,
            sources: ['package.json'],
          },
        ],
      },
    })
  );
  await page.route('**/api/repos/1/star-history?**', (route) =>
    route.fulfill({
      json: {
        points: [
          { stargazersCount: 12_000, capturedAt: '2026-07-01T00:00:00Z' },
          { stargazersCount: 12_500, capturedAt: '2026-08-01T00:00:00Z' },
        ],
        growth: { starsGained: 500, percentGrowth: 4.2, enoughHistory: true },
      },
    })
  );

  await page.goto('/explore/codevetter/starboard');
  await expect(page.getByRole('heading', { name: 'Repository Intelligence' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'starboard', level: 1 })).toBeVisible();
  if ((page.viewportSize()?.width ?? 0) < 640) {
    await expect(page.getByRole('button', { name: 'Open product navigation' })).toBeVisible();
  } else {
    await expect(page.getByRole('link', { name: 'Discover', exact: true })).toBeVisible();
  }
  await expect(page.getByRole('heading', { name: 'Similar projects' })).toBeVisible();
  await expect(page.getByText('Discussion', { exact: true })).toHaveCount(0);

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth
  );
  expect(overflow).toBe(false);

  if (testInfo.project.name === 'desktop') {
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth > document.documentElement.clientWidth
        )
      ).toBe(false);
      await page.screenshot({
        path: `.fleet-local/evidence/core-discovery-hardening/after-${width}.png`,
        fullPage: true,
      });
    }
  }
});

test('uncataloged public preview asks for sign-in without presenting a rate-limit failure', async ({
  page,
}) => {
  await page.route('**/api/project-preview?**', (route) =>
    route.fulfill({
      status: 401,
      json: {
        error: 'Sign in to preview a repository that is not in the Starboard catalog yet.',
        loginRequired: true,
      },
    })
  );

  await page.goto('/project-preview?repository=acme%2Fprivate-to-catalog');
  await expect(page.locator('section[role="alert"]')).toContainText(
    'Sign in to preview a repository that is not in the Starboard catalog yet.'
  );
  await expect(page.getByRole('link', { name: 'Sign in to preview' })).toBeVisible();
  await expect(page.getByText(/rate limit/i)).toHaveCount(0);
});

for (const surface of ['public-preview', 'connected-project'] as const) {
  test(`${surface} discloses unavailable retrieval rather than a fully searched empty result`, async ({
    page,
    context,
  }, testInfo) => {
    const project = {
      id: 152,
      name: 'checkout',
      fullName: 'acme/checkout',
      ownerLogin: 'acme',
      language: 'TypeScript',
      topics: ['payments'],
      tools: [],
      description: 'Payments orchestration for services.',
      htmlUrl: 'https://github.com/acme/checkout',
    };
    const response = {
      project,
      source: 'catalog',
      context: { tools: [] },
      similarProjects: [],
      recommendedTools: [],
      fallback: true,
      quality: { status: 'reviewed' },
      retrieval: {
        mode: 'lexical-structured',
        candidateCount: 0,
        semanticCandidates: 0,
        lexicalCandidates: 0,
        structuredCandidates: 0,
        unavailableSources: ['semantic'],
      },
    };
    if (surface === 'connected-project') {
      const token = await encode({
        secret: 'starboard-browser-test-secret-at-least-32-characters',
        salt: 'authjs.session-token',
        token: { sub: 'fixture-user', githubId: 'fixture-user', name: 'Fixture user' },
      });
      await context.addCookies([
        { name: 'authjs.session-token', value: token, url: testInfo.project.use.baseURL as string },
      ]);
      await page.route('**/api/auth/session', (route) =>
        route.fulfill({
          json: {
            user: { name: 'Fixture user', githubId: 'fixture-user' },
            expires: '2099-01-01T00:00:00Z',
          },
        })
      );
      await page.route('**/api/projects', (route) =>
        route.fulfill({ json: { projects: [project] } })
      );
      await page.route('**/api/projects/152/recommendations?**', (route) =>
        route.fulfill({ json: response })
      );
      await page.goto('/projects/152');
    } else {
      await page.route('**/api/project-preview?**', (route) => route.fulfill({ json: response }));
      await page.goto('/project-preview?repository=acme%2Fcheckout');
    }
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: 'Meaning-based retrieval is temporarily unavailable' })
    ).toBeVisible();
    await expect(
      page.getByText('No reviewed matches in available sources', { exact: true })
    ).toBeVisible();
    await expect(page.getByText('No relevant matches', { exact: true })).toHaveCount(0);
    await expect(
      page.getByText(/No sufficiently relevant matches were found in the available sources/)
    ).toBeVisible();
  });
}

test('public API routes are reachable through the Worker edge on GET', async ({ request }) => {
  // Regression guard for the `agent-edge.mjs` `/api/*` catch-all that 404'd
  // every real route handler before OpenNext ever saw the request. Statuses
  // vary with the e2e database contents, so assert only that these are NOT the
  // edge's "Unknown API path" 404.
  for (const path of ['/api/health', '/api/discover', '/api/tools', '/api/auth/session']) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(
      response.status(),
      `${path} was 404'd — the edge is shadowing the Next.js route again`
    ).not.toBe(404);
  }

  // The edge's own surface still works...
  const catalog = await request.get('/api/ai');
  expect(catalog.status()).toBe(200);
  expect((await catalog.json()).name).toBe('Starboard');

  // ...and a genuinely unknown API path still answers in JSON, not HTML.
  const unknown = await request.get('/api/definitely-not-a-real-path');
  expect(unknown.status()).toBe(404);
  expect(unknown.headers()['content-type']).toContain('application/json');
  expect((await unknown.json()).error.code).toBe('not_found');
});

test('repository HTML includes public content without JavaScript and malformed paths return 404', async ({
  request,
}) => {
  const response = await request.get('/explore/codevetter/starboard', {
    headers: { 'user-agent': 'Googlebot' },
  });
  expect(response.status()).toBe(200);
  const visibleHtml = (await response.text()).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  expect(visibleHtml).toMatch(/<h1[^>]*>starboard<\/h1>/);
  expect(visibleHtml).toContain('Project-aware open-source discovery and tool intelligence.');
  expect(visibleHtml).toContain('TypeScript');
  expect(visibleHtml).not.toContain('accessToken');

  const malformed = await request.get('/explore/codevetter/starboard/extra', {
    headers: { 'user-agent': 'Googlebot' },
  });
  expect(malformed.status()).toBe(404);
  expect(await malformed.text()).toMatch(/name="robots"[^>]*content="noindex"/);
});

test('shared identity, local fonts and keyboard controls survive theme changes', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.stack ?? error.message));
  await page.route('**/discover/data**', async (route) => {
    // Keep navigation usable while a result request is pending.
    await new Promise((resolve) => setTimeout(resolve, 250));
    await route.fulfill({
      json: {
        repos: [repo],
        total: 1,
        facets: { languages: [], lists: [], tags: [], tools: [] },
        minStars: 5000,
      },
    });
  });
  const firstSession = page.waitForResponse('**/api/auth/session');
  await page.goto('/discover');
  await (await firstSession).finished();
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => localStorage.setItem('theme', value), theme);
    // Let automatic RSC prefetches finish before replacing the document.
    // WebKit reports their navigation cancellation as pageerror (Playwright #43120).
    await page.waitForLoadState('networkidle');
    const session = page.waitForResponse('**/api/auth/session');
    await page.reload();
    await (await session).finished();
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /light/);
    const identity = await page.evaluate(() => {
      const style = getComputedStyle(document.body);
      const sample = document.createElement('span');
      sample.style.color = 'var(--brand)';
      document.body.append(sample);
      const brand = getComputedStyle(sample).color;
      sample.remove();
      return {
        font: style.fontFamily,
        brand,
        background: style.backgroundColor,
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    expect(identity.font).toContain('Figtree');
    expect(
      await page
        .locator('[data-feedback-widget].smw-root')
        .evaluate((root) => getComputedStyle(root).fontFamily)
    ).toBe(identity.font);
    expect(identity.brand).toBe(theme === 'light' ? 'oklch(0.205 0 0)' : 'oklch(0.922 0 0)');
    expect(identity.background).toBe(theme === 'light' ? 'oklch(1 0 0)' : 'oklch(0.145 0 0)');
    expect(identity.overflow).toBe(false);
    const search = page.getByPlaceholder('Search repos...');
    const query = `shared-ui-${theme}`;
    await search.focus();
    await search.press('ControlOrMeta+A');
    await page.keyboard.type(query);
    await expect(search).toBeFocused();
    await expect(page.getByRole('link', { name: /codevetter\/starboard/i })).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe(query);
    await expect(page.getByRole('region', { name: 'Repository results' })).toHaveAttribute(
      'aria-busy',
      'false'
    );
    await page.screenshot({ path: testInfo.outputPath(`discover-${theme}.png`), fullPage: true });
  }
  expect(errors).toEqual([]);
});

test('login preserves project context and theme identity through a recoverable error', async ({
  page,
}, testInfo) => {
  await page.goto('/login');
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => localStorage.setItem('theme', value), theme);
    await page.goto(
      '/login?callbackUrl=%2Fprojects%3Frepository%3Dvercel%2Fnext.js&error=OAuthCallback'
    );
    await expect(page.getByRole('heading', { name: 'Connect vercel/next.js' })).toBeVisible();
    await expect(
      page.getByRole('alert').filter({ hasText: 'GitHub callback failed' })
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Continue with GitHub' })).toBeEnabled();
    expect(
      await page.evaluate(() => {
        const foreground = getComputedStyle(document.querySelector('h2')!).color;
        const background = getComputedStyle(document.body).backgroundColor;
        return {
          foreground,
          background,
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      })
    ).toEqual({
      foreground: theme === 'light' ? 'oklch(0.145 0 0)' : 'oklch(0.985 0 0)',
      background: theme === 'light' ? 'oklch(1 0 0)' : 'oklch(0.145 0 0)',
      overflow: false,
    });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: testInfo.outputPath(`login-${theme}.png`), fullPage: true });
  }
});
