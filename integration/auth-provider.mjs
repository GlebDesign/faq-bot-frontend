import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';

// Development-only substitute for the two Supabase Auth calls made by the unmodified Go binary.
// This is not a cabinet API substitute: all sessions, authorization and business data live in Go/PostgreSQL.
export async function startAuthProvider({ port, file, apiKey }) {
  const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { users: [] };
  const persist = () => {
    writeFileSync(file + '.tmp', JSON.stringify(state), { mode: 0o600 });
    renameSync(file + '.tmp', file);
  };
  const hash = (password, salt) => scryptSync(password, salt, 32);
  function add(email, password) {
    const salt = randomBytes(32).toString('hex');
    const user = {
      id: randomUUID(),
      email,
      salt,
      passwordHash: hash(password, salt).toString('hex'),
    };
    state.users.push(user);
    persist();
    return user;
  }
  for (const email of [
    'demo@example.com',
    'admin@example.com',
    'auditor@example.com',
    'operator@example.com',
  ])
    if (!state.users.some((u) => u.email === email)) add(email, 'demopassword');
  const send = (res, status, value) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(value));
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const register = url.pathname === '/auth/v1/signup';
    if (
      req.method !== 'POST' ||
      (!register && (url.pathname !== '/auth/v1/token' || url.search !== '?grant_type=password'))
    )
      return send(res, 404, { error: 'not_found' });
    if (req.headers.apikey !== apiKey) return send(res, 403, { error: 'forbidden' });
    let input;
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 4096) throw Error();
        chunks.push(chunk);
      }
      input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return send(res, 400, { error: 'invalid_request' });
    }
    if (
      !input ||
      typeof input.email !== 'string' ||
      typeof input.password !== 'string' ||
      !/^[^\s@]+@[^\s@]+$/.test(input.email) ||
      input.password.length < 8 ||
      Buffer.byteLength(input.password) > 1024
    )
      return send(res, 400, { error: 'invalid_credentials' });
    let user = state.users.find((u) => u.email.toLowerCase() === input.email.toLowerCase());
    if (register) {
      if (user) return send(res, 422, { error: 'already_registered' });
      user = add(input.email, input.password);
    } else if (
      !user ||
      !timingSafeEqual(hash(input.password, user.salt), Buffer.from(user.passwordHash, 'hex'))
    )
      return send(res, 401, { error: 'invalid_credentials' });
    send(res, 200, { access_token: randomBytes(32).toString('hex'), user: { id: user.id } });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  return {
    users: state.users,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections();
      }),
  };
}
