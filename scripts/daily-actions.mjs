const endpoint = 'https://health.sassmaker.com/v1/fleet/daily-actions';
const day = 86400000;
const ist = 19800000;

// No timestamp-leading index. Limit the source before filtering by day.
// A sentinel means that even a positive count cannot be reported as complete.
const sql = `SELECT COUNT(*) AS scanned,
  COUNT(CASE WHEN stamp >= ? AND stamp < ? THEN 1 END) AS total,
  COUNT(CASE WHEN typeof(stamp) = 'text' AND datetime(stamp, '+0 seconds') = stamp THEN 1 END) AS valid
  FROM (SELECT connected_at AS stamp FROM user_projects LIMIT 10001)`;

function requireValid(condition) {
  if (!condition) throw new Error('Unavailable aggregate');
}

async function request(fetcher, url, token, body) {
  requireValid(typeof token === 'string' && token.length > 0);
  const response = await fetcher(url, {
    method: body ? 'POST' : 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  requireValid(response.ok);
  return response;
}

export async function publish(env, fetcher, now) {
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  const db = env.D1_DATABASE_ID;
  requireValid(
    /^[a-f0-9]{32}$/i.test(account) && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(db)
  );
  const oidc = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  requireValid(
    oidc.protocol === 'https:' && oidc.hostname.endsWith('.actions.githubusercontent.com')
  );
  oidc.searchParams.set('audience', endpoint);

  const end = Math.floor((now + ist) / day) * day - ist;
  const date = new Date(end - day + ist).toISOString().slice(0, 10);
  const params = [end - day, end].map((ms) =>
    new Date(ms).toISOString().slice(0, 19).replace('T', ' ')
  );
  const d1 = await request(
    fetcher,
    `https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${db}/query`,
    env.CLOUDFLARE_API_TOKEN,
    { sql, params }
  );
  const payload = await d1.json();
  const result = payload.result?.[0];
  requireValid(
    payload.success === true &&
      payload.result.length === 1 &&
      result.success === true &&
      result.results.length === 1
  );
  const { scanned, valid, total } = result.results[0];
  requireValid(
    Number.isSafeInteger(scanned) &&
      scanned >= 0 &&
      scanned <= 10000 &&
      valid === scanned &&
      Number.isSafeInteger(total) &&
      total >= 0 &&
      total <= scanned
  );
  const identity = await request(fetcher, oidc, env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
  await request(fetcher, endpoint, (await identity.json()).value, { date, count: total });
}
