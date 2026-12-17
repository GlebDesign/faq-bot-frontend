import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { startAuthProvider } from './auth-provider.mjs';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const backendSha = '8a270914b5affe407c55ed556e2333bc89f7ab85';
const root = join(frontend, '.go-integration');
mkdirSync(root, { recursive: true, mode: 0o700 });
const ephemeral = process.env.GO_INTEGRATION_EPHEMERAL === '1';
const data = ephemeral ? await mkdtemp(join(tmpdir(), 'faq-go-stack-')) : join(root, 'runtime');
mkdirSync(data, { recursive: true, mode: 0o700 });
const port = (key, fallback) => {
  const value = Number(process.env[key] || fallback);
  if (!Number.isInteger(value) || value < 1024 || value > 65535) throw Error(`Invalid ${key}`);
  return value;
};
const webPort = port('GO_FRONTEND_PORT', 5173),
  apiPort = port('GO_API_PORT', 8080),
  pgPort = port('GO_POSTGRES_PORT', 55432),
  authPort = port('GO_AUTH_PORT', 8091);
const origin = `http://127.0.0.1:${webPort}`;
const documentStorage = process.env.GO_DOCUMENT_STORAGE ?? 'postgres';
const broker =
  process.env.AMQP_URL || (documentStorage === 'postgres' ? 'amqp://127.0.0.1:5672/' : '');
const children = [];
let provider;
let stopping = false;
const configFile = join(data, 'secrets.json');
const config = existsSync(configFile)
  ? JSON.parse(readFileSync(configFile, 'utf8'))
  : {
      admin: randomBytes(32).toString('hex'),
      migrator: randomBytes(32).toString('hex'),
      api: randomBytes(32).toString('hex'),
      provider: randomBytes(32).toString('hex'),
      cursor: randomBytes(32).toString('hex'),
    };
writeFileSync(configFile, JSON.stringify(config), { mode: 0o600 });
chmodSync(configFile, 0o600);
const sanitize = (value) => {
  let text = String(value);
  for (const secret of Object.values(config)) text = text.replaceAll(secret, '[redacted]');
  return text;
};
function execute(command, args, options = {}) {
  const { input, ...other } = options;
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, {
      cwd: frontend,
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...other,
    });
    children.push(child);
    let output = '';
    child.stdout.on('data', (part) => {
      output += part;
    });
    child.stderr.on('data', (part) => {
      output += part;
    });
    child.on('error', () => reject(Error(`Cannot run ${command}`)));
    child.on('exit', (code) =>
      code === 0
        ? resolveRun(output)
        : reject(Error(`${command} failed (${code}): ${sanitize(output)}`)),
    );
    child.stdin.end(input);
  });
}
function start(command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: frontend,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });
  children.push(child);
  let tail = '';
  const capture = (part) => {
    tail = (tail + sanitize(part)).slice(-5000);
  };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  child.on('error', () => {
    if (!stopping) {
      process.stderr.write(`Cannot start ${command}\n`);
      void stop(1);
    }
  });
  child.on('exit', (code) => {
    if (!stopping) {
      process.stderr.write(`${command} exited (${code})\n${tail}\n`);
      void stop(1);
    }
  });
  return child;
}
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  await provider?.close();
  for (const child of [...children].reverse()) if (child.exitCode === null) child.kill('SIGTERM');
  await Promise.all(
    children.map((child) =>
      child.exitCode !== null
        ? Promise.resolve()
        : new Promise((resolveStop) => {
            child.once('exit', resolveStop);
            const timer = setTimeout(() => {
              if (child.exitCode === null) child.kill('SIGKILL');
            }, 5000);
            timer.unref();
          }),
    ),
  );
  if (ephemeral) await rm(data, { recursive: true, force: true });
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
async function free(port) {
  await new Promise((resolveFree, reject) => {
    const server = createServer();
    server.once('error', () =>
      reject(Error(`Port ${port} is already in use; no existing service was stopped.`)),
    );
    server.listen(port, '127.0.0.1', () => server.close(resolveFree));
  });
}
async function waitFor(check, label) {
  const end = Date.now() + 45000;
  let last;
  while (Date.now() < end && !stopping) {
    try {
      await check();
      return;
    } catch (error) {
      last = error;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw Error(`Timed out waiting for ${label}: ${sanitize(last?.message || '')}`);
}
async function ready(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
  if (!response.ok) throw Error(`HTTP ${response.status}`);
}
try {
  if (new Set([webPort, apiPort, pgPort, authPort]).size !== 4)
    throw Error('All integration ports must be different.');
  for (const value of [webPort, apiPort, pgPort, authPort]) await free(value);
  let backend = process.env.GO_BACKEND_DIR
    ? resolve(process.env.GO_BACKEND_DIR)
    : join(root, `backend-${backendSha.slice(0, 12)}`);
  if (!existsSync(join(backend, '.git'))) {
    if (process.env.GO_BACKEND_DIR) throw Error('GO_BACKEND_DIR must be a Git checkout.');
    console.log('Fetching pinned Go backend...');
    await execute('git', ['init', backend]);
    const sibling = resolve(frontend, '../backend');
    let source = 'https://github.com/GlebDesign/faq-bot-backend.git';
    if (
      existsSync(join(sibling, '.git')) &&
      (await execute('git', ['-C', sibling, 'rev-parse', 'HEAD'])).trim() === backendSha &&
      !(await execute('git', ['-C', sibling, 'status', '--porcelain'])).trim()
    )
      source = sibling;
    await execute('git', ['-C', backend, 'fetch', '--depth=1', source, backendSha]);
    await execute('git', ['-C', backend, 'checkout', '--detach', 'FETCH_HEAD']);
  }
  const actual = (await execute('git', ['-C', backend, 'rev-parse', 'HEAD'])).trim();
  if (actual !== backendSha) throw Error(`Expected backend ${backendSha}, received ${actual}.`);
  if ((await execute('git', ['-C', backend, 'status', '--porcelain'])).trim())
    throw Error('Backend checkout has local changes. Use a clean checkout for integration checks.');
  const binaries = [
    process.env.GO_POSTGRES_BIN,
    '/opt/homebrew/opt/postgresql@18/bin',
    '/opt/homebrew/opt/postgresql/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/lib/postgresql/15/bin',
  ].filter(Boolean);
  let pgBin = binaries.find(
    (bin) => existsSync(join(bin, 'initdb')) && existsSync(join(bin, 'postgres')),
  );
  if (!pgBin) {
    const result = await execute('sh', ['-c', 'command -v initdb']);
    pgBin = dirname(result.trim());
  }
  const pgData = join(data, 'postgres');
  const first = !existsSync(join(pgData, 'PG_VERSION'));
  const pgEnv = {
    ...process.env,
    PGHOST: '127.0.0.1',
    PGPORT: String(pgPort),
    PGUSER: 'faq_integration_admin',
    PGPASSWORD: config.admin,
    PGDATABASE: 'postgres',
    PGCONNECT_TIMEOUT: '2',
  };
  const psql = async (sql, db = 'postgres') =>
    execute(join(pgBin, 'psql'), ['-X', '-v', 'ON_ERROR_STOP=1', '-At'], {
      env: { ...pgEnv, PGDATABASE: db },
      input: sql,
    });
  if (first) {
    console.log('Preparing isolated PostgreSQL...');
    const pw = join(data, 'postgres-password');
    writeFileSync(pw, config.admin + '\n', { mode: 0o600 });
    await execute(join(pgBin, 'initdb'), [
      '-D',
      pgData,
      '-U',
      'faq_integration_admin',
      '--pwfile',
      pw,
      '--auth-host=scram-sha-256',
      '--auth-local=scram-sha-256',
      '--encoding=UTF8',
      '--no-locale',
    ]);
  }
  const conf = [
    `listen_addresses = '127.0.0.1'`,
    `port = ${pgPort}`,
    `unix_socket_directories = ''`,
    `log_statement = 'none'`,
    `log_min_error_statement = 'panic'`,
    `password_encryption = 'scram-sha-256'`,
  ].join('\n');
  writeFileSync(join(pgData, 'integration.conf'), conf + '\n');
  let base = readFileSync(join(pgData, 'postgresql.conf'), 'utf8');
  if (!base.includes("include = 'integration.conf'"))
    writeFileSync(join(pgData, 'postgresql.conf'), base + "\ninclude = 'integration.conf'\n");
  start(join(pgBin, 'postgres'), ['-D', pgData]);
  await waitFor(() => psql('SELECT 1;'), 'PostgreSQL');
  await psql(`DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='faq_migrator') THEN CREATE ROLE faq_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${config.migrator}'; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='faq_api') THEN CREATE ROLE faq_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${config.api}'; END IF;
  END $$;`);
  if (!(await psql("SELECT 1 FROM pg_database WHERE datname='faq_go';")).trim())
    await psql('CREATE DATABASE faq_go OWNER faq_migrator;');
  await psql(
    `REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT USAGE,CREATE ON SCHEMA public TO faq_migrator; GRANT USAGE ON SCHEMA public TO faq_api; GRANT CONNECT ON DATABASE faq_go TO faq_migrator,faq_api; ALTER ROLE faq_migrator IN DATABASE faq_go SET search_path=public; ALTER ROLE faq_api IN DATABASE faq_go SET search_path=public;`,
    'faq_go',
  );
  const dsn = (role, pw) => `postgres://${role}:${pw}@127.0.0.1:${pgPort}/faq_go?sslmode=disable`;
  const goEnv = { ...process.env, GOCACHE: join(root, 'go-build') };
  for (const key of [
    'SUPABASE_URL',
    'SUPABASE_KEY',
    'AUTH_ORIGIN',
    'AUTH_ALLOW_INSECURE_HTTP',
    'AGENT_CURSOR_KEY',
    'DATABASE_URL',
    'MIGRATIONS_PATH',
  ])
    delete goEnv[key];
  const apiBinary = join(root, 'faq-api');
  const migrationBinary = join(root, 'faq-migrate');
  console.log('Building unmodified Go API...');
  await execute('go', ['build', '-o', apiBinary, './cmd/api'], {
    cwd: join(backend, 'backend'),
    env: goEnv,
  });
  await execute('go', ['build', '-o', migrationBinary, './cmd/migrate'], {
    cwd: join(backend, 'backend'),
    env: goEnv,
  });
  if (!first && !ephemeral) {
    const backup = join(data, `before-${backendSha.slice(0, 12)}.dump`);
    if (!existsSync(backup)) {
      console.log('Backing up local integration database before migrations...');
      await execute(join(pgBin, 'pg_dump'), ['--format=custom', '--file', backup], {
        env: { ...pgEnv, PGDATABASE: 'faq_go' },
      });
      chmodSync(backup, 0o600);
    }
  }
  console.log('Applying backend migrations...');
  await execute(migrationBinary, [], {
    env: {
      ...goEnv,
      APP_ENV: 'development',
      DATABASE_URL: dsn('faq_migrator', config.migrator),
      MIGRATIONS_PATH: join(backend, 'backend/migrations'),
    },
  });
  await psql(readFileSync(join(frontend, 'integration/api-grants.sql'), 'utf8'), 'faq_go');
  const rights = (
    await execute(join(pgBin, 'psql'), ['-X', '-v', 'ON_ERROR_STOP=1', '-At'], {
      env: { ...pgEnv, PGUSER: 'faq_api', PGPASSWORD: config.api, PGDATABASE: 'faq_go' },
      input:
        "SELECT current_user,rolsuper,has_table_privilege(current_user,'public.audit_events','UPDATE'),has_schema_privilege(current_user,'public','CREATE') FROM pg_roles WHERE rolname=current_user;",
    })
  ).trim();
  if (rights !== 'faq_api|f|f|f') throw Error('API database role has unexpected privileges.');
  provider = await startAuthProvider({
    port: authPort,
    file: join(data, 'auth-provider.json'),
    apiKey: config.provider,
  });
  start(apiBinary, [], {
    env: {
      ...goEnv,
      APP_ENV: 'development',
      HTTP_LISTEN_ADDR: `127.0.0.1:${apiPort}`,
      DATABASE_URL: dsn('faq_api', config.api),
      SUPABASE_URL: `http://127.0.0.1:${authPort}`,
      SUPABASE_KEY: config.provider,
      AUTH_ORIGIN: origin,
      AUTH_ALLOW_INSECURE_HTTP: 'true',
      AGENT_CURSOR_KEY: config.cursor,
      DOCUMENT_STORAGE: documentStorage,
      AMQP_URL: broker,
      TRIAL_REQUESTS: '25',
      TRIAL_DAYS: '14',
    },
  });
  await waitFor(() => ready(`http://127.0.0.1:${apiPort}/health/ready`), 'Go API');
  async function bootstrap(email) {
    let response = await fetch(`http://127.0.0.1:${apiPort}/api/v1/auth/csrf`);
    const cookie = response.headers.getSetCookie()[0].split(';')[0];
    const csrf = await response.json();
    response = await fetch(`http://127.0.0.1:${apiPort}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: cookie,
        'X-CSRF-Token': csrf.csrf_token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, password: 'demopassword' }),
    });
    if (!response.ok) throw Error(`Go bootstrap failed with HTTP ${response.status}`);
    return (await response.json()).identity;
  }
  const owner = await bootstrap('demo@example.com');
  const operator = await bootstrap('operator@example.com');
  for (const [email, audit] of [
    ['admin@example.com', false],
    ['auditor@example.com', true],
  ]) {
    const subject = provider.users.find((u) => u.email === email).id;
    if (!/^[a-f0-9-]{36}$/.test(subject)) throw Error('Invalid fixture subject');
    await psql(
      `INSERT INTO users (id,auth_subject) VALUES(gen_random_uuid(),'${subject}') ON CONFLICT(auth_subject) DO NOTHING; INSERT INTO account_members(user_id,account_id,role,audit_read) SELECT id,'${owner.account_id}','admin',${audit} FROM users WHERE auth_subject='${subject}' ON CONFLICT(user_id,account_id) DO UPDATE SET role='admin',audit_read=${audit};`,
      'faq_go',
    );
  }
  await psql(
    `INSERT INTO platform_package_managers(user_id) VALUES('${operator.user_id}') ON CONFLICT DO NOTHING; INSERT INTO platform_support_operators(user_id) VALUES('${operator.user_id}') ON CONFLICT DO NOTHING; INSERT INTO quota_packages(id,name,request_count) VALUES ('00000000-0000-4000-8000-000000000201','Стартовый',1000),('00000000-0000-4000-8000-000000000202','Для команды',5000),('00000000-0000-4000-8000-000000000203','Для бизнеса',10000) ON CONFLICT DO NOTHING;`,
    'faq_go',
  );
  const fixtures = readFileSync(join(frontend, 'integration/demo-fixtures.sql'), 'utf8')
    .replaceAll('__ACCOUNT_ID__', owner.account_id)
    .replaceAll('__CABINET_ORIGIN__', origin);
  await psql(fixtures, 'faq_go');
  const manifest = {
    backend_sha: backendSha,
    api: `http://127.0.0.1:${apiPort}`,
    frontend: origin,
    schema: (
      await psql("SELECT version::text || '/' || dirty::text FROM schema_migrations;", 'faq_go')
    ).trim(),
    database_role: 'faq_api',
    database_privileges: { superuser: false, update_audit: false, create_tables: false },
    auth_provider: 'local-test-provider',
    document_storage: documentStorage,
    ai_enabled: !!process.env.AI_ADDRESS,
    queue_configured: !!broker,
    ephemeral,
  };
  writeFileSync(join(data, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
  start(
    process.execPath,
    [
      join(frontend, 'node_modules/vite/bin/vite.js'),
      '--host',
      '127.0.0.1',
      '--port',
      String(webPort),
      '--strictPort',
    ],
    {
      env: {
        ...process.env,
        VITE_AUTH_MODE: 'real',
        VITE_AGENTS_MODE: 'real',
        VITE_API_MODE: 'mock',
        VITE_MOCK_API: 'false',
        VITE_API_URL: '/api',
        API_PROXY_TARGET: manifest.api,
      },
    },
  );
  await waitFor(() => ready(origin), 'frontend');
  if (documentStorage === 'postgres')
    console.log(
      'Documents are stored in PostgreSQL. Indexing requires a live RabbitMQ and AI worker; without them jobs remain pending.',
    );
  console.log(
    `Go integration ready: ${origin}\nBackend: ${backendSha}\nDatabase: schema ${manifest.schema}, role faq_api\nAuthentication provider: local test substitute (not cloud Supabase)`,
  );
} catch (error) {
  process.stderr.write(sanitize(error.message) + '\n');
  await stop(1);
}
