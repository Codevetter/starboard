import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, closeSync, linkSync, openSync, readFileSync, unlinkSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const dimensions = 768;
// Node 22 has no Float16Array. This lookup also preserves negative zero and
// half-precision subnormals when checking whether the conversion is lossless.
const halfValues = new Float32Array(0x10000);
const halfBits = new Uint32Array(halfValues.buffer);
const exactHalf = new Map();
for (let bits = 0; bits < halfValues.length; bits++) {
  const exponent = (bits >>> 10) & 31;
  if (exponent === 31) continue;
  const fraction = bits & 1023;
  const sign = (bits & 0x8000) === 0 ? 1 : -1;
  halfValues[bits] =
    exponent === 0 ? sign * fraction * 2 ** -24 : sign * (1024 + fraction) * 2 ** (exponent - 25);
  exactHalf.set(halfBits[bits], bits);
}

function repoId(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1 || String(id) !== String(value))
    throw new Error('Expected a positive, canonical repository ID.');
  return id;
}

function membership(ids) {
  if (!Array.isArray(ids)) throw new Error('Expected an array of repository IDs.');
  const result = new Set(ids.map(repoId));
  if (result.size !== ids.length) throw new Error('Duplicate repository membership.');
  return result;
}

function encode(values) {
  if (
    !Array.isArray(values) ||
    values.length !== dimensions ||
    !values.every((value) => typeof value === 'number' && Number.isFinite(Math.fround(value)))
  )
    throw new Error('Expected a finite 768-dimensional vector.');
  const raw = Buffer.allocUnsafe(dimensions * 4);
  const packed = Buffer.allocUnsafe(dimensions * 2);
  let useHalf = true;
  let squared = 0;
  for (const [i, value] of values.entries()) {
    raw.writeFloatLE(value, i * 4);
    const stored = raw.readFloatLE(i * 4);
    squared += stored * stored;
    const bits = exactHalf.get(raw.readUInt32LE(i * 4));
    if (bits === undefined) useHalf = false;
    else packed.writeUInt16LE(bits, i * 2);
  }
  if (!(squared > 0)) throw new Error('Cosine similarity requires a nonzero vector.');
  return {
    coordinates: useHalf ? packed : raw,
    norm: Math.sqrt(squared),
    sha256: createHash('sha256').update(raw).digest('hex'),
  };
}

function decoded(buffer) {
  const b = Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (b.length !== dimensions * 2 && b.length !== dimensions * 4)
    throw new Error('Invalid vector length.');
  const values = new Float32Array(dimensions);
  for (let i = 0; i < dimensions; i++)
    values[i] =
      b.length === dimensions * 2 ? halfValues[b.readUInt16LE(i * 2)] : b.readFloatLE(i * 4);
  return values;
}

// Publish to a new private file only after the complete input and exact
// membership have passed. A failed refresh leaves every existing snapshot intact.
export async function buildSnapshot(target, allowedIds, records) {
  const expected = membership(allowedIds);
  if (!expected.size) throw new Error('Cannot publish an empty catalog.');
  const partial = `${target}.${randomUUID()}.partial`;
  closeSync(openSync(partial, 'wx', 0o600));
  let db;
  try {
    db = new DatabaseSync(partial);
    db.exec(
      'PRAGMA page_size=32768; BEGIN; CREATE TABLE vectors (id INTEGER PRIMARY KEY, coordinates BLOB NOT NULL, norm REAL NOT NULL, sha256 TEXT NOT NULL);'
    );
    const insert = db.prepare('INSERT INTO vectors VALUES (?,?,?,?)');
    let count = 0;
    let halfCount = 0;
    for await (const row of records) {
      const id = repoId(row.id);
      if (
        repoId(row.metadata?.repoId) !== id ||
        (row.namespace != null && row.namespace !== '') ||
        !expected.delete(id)
      )
        throw new Error('Vector namespace, metadata, ID or membership mismatch.');
      const { coordinates, norm, sha256 } = encode(row.values);
      insert.run(id, coordinates, norm, sha256);
      if (coordinates.length === dimensions * 2) halfCount++;
      count++;
    }
    if (expected.size) throw new Error('Incomplete catalog membership.');
    db.exec('COMMIT;');
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok')
      throw new Error('Invalid snapshot.');
    db.close();
    db = undefined;
    chmodSync(partial, 0o600);
    linkSync(partial, target);
    return { count, halfCount, fullCount: count - halfCount };
  } finally {
    db?.close();
    unlinkSync(partial);
  }
}

export function verifySnapshot(path, allowedIds) {
  const expected = membership(allowedIds);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok')
      throw new Error('Invalid snapshot.');
    let verified = 0;
    for (const row of db.prepare('SELECT * FROM vectors').iterate()) {
      if (!expected.delete(row.id)) throw new Error('Unexpected repository ID in snapshot.');
      const { norm, sha256 } = encode(Array.from(decoded(row.coordinates)));
      if (norm !== row.norm || sha256 !== row.sha256)
        throw new Error('Vector checksum or norm mismatch.');
      verified++;
    }
    if (!verified || expected.size) throw new Error('Incomplete catalog membership.');
    return { verified };
  } finally {
    db.close();
  }
}

export function searchSnapshot(path, allowedIds, input, topK) {
  if (!Number.isSafeInteger(topK) || topK < 1 || topK > 100)
    throw new Error('Expected topK from 1 to 100.');
  const allowed = membership(allowedIds);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    let query;
    let norm;
    if (Array.isArray(input)) {
      const packed = encode(input);
      query = decoded(packed.coordinates);
      norm = packed.norm;
    } else {
      const id = repoId(input);
      if (!allowed.has(id)) return [];
      const row = db.prepare('SELECT coordinates,norm FROM vectors WHERE id=?').get(id);
      if (!row) return [];
      query = decoded(row.coordinates);
      norm = row.norm;
    }
    const matches = [];
    for (const row of db.prepare('SELECT id,coordinates,norm FROM vectors').iterate()) {
      if (!allowed.has(row.id)) continue;
      const values = decoded(row.coordinates);
      let dot = 0;
      for (let i = 0; i < dimensions; i++) dot += query[i] * values[i];
      matches.push({ repoId: row.id, distance: Math.max(0, 1 - dot / (norm * row.norm)) });
    }
    return matches.sort((a, b) => a.distance - b.distance || a.repoId - b.repoId).slice(0, topK);
  } finally {
    db.close();
  }
}

async function* fromStdin() {
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity }))
    if (line.trim()) yield JSON.parse(line);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [action, path, members, arg, k] = process.argv.slice(2);
  let result;
  if (action === 'build' && path && members && !arg)
    result = await buildSnapshot(path, JSON.parse(readFileSync(members, 'utf8')), fromStdin());
  else if (action === 'verify' && path && members && !arg)
    result = verifySnapshot(path, JSON.parse(readFileSync(members, 'utf8')));
  else if (action === 'query' && path && members && arg && k)
    result = searchSnapshot(
      path,
      JSON.parse(readFileSync(members, 'utf8')),
      arg === '-' ? JSON.parse(readFileSync(0, 'utf8')) : arg,
      Number(k)
    );
  else
    throw new Error(
      'Use build NEW.sqlite allowed-ids.json < vectors.ndjson, verify INDEX.sqlite allowed-ids.json, or query INDEX.sqlite allowed-ids.json REPO_ID|- TOP_K (a query vector is read from stdin for -).'
    );
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
