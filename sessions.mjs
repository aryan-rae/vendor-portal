import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const directory = new URL('./.portal-data/', import.meta.url);
mkdirSync(directory, { recursive: true, mode: 0o700 });
const keyPath = new URL('session.key', directory);
try {
  writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 });
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
export const sessionKey = readFileSync(keyPath);
if (sessionKey.length !== 32) throw new Error('Invalid local session key.');

const db = new DatabaseSync(fileURLToPath(new URL('sessions.sqlite', directory)));
db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    account_version TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions (expires_at);
`);

const insert = db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)');
const lookup = db.prepare('SELECT email, account_version, expires_at FROM sessions WHERE token_hash = ?');
const remove = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
const prune = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');
const hashToken = token => createHash('sha256').update(token).digest('hex');

export function saveSession(token, { email, version }, expiresAt) {
  insert.run(hashToken(token), email, version, expiresAt);
}

export function findSession(token, accounts) {
  if (!token) return undefined;
  const hash = hashToken(token);
  const row = lookup.get(hash);
  if (!row) return undefined;
  const account = accounts.get(row.email);
  if (!account || account.version !== row.account_version || row.expires_at <= Date.now()) {
    remove.run(hash);
    return undefined;
  }
  return account;
}

export function deleteSession(token) {
  if (token) remove.run(hashToken(token));
}

export function pruneSessions() {
  prune.run(Date.now());
}
