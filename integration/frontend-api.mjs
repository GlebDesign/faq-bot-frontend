import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const target = process.env.API_PROXY_TARGET;
if (!target) throw Error('Укажите API_PROXY_TARGET — адрес Go API общего стенда.');
const url = new URL(target);
if (
  !['http:', 'https:'].includes(url.protocol) ||
  url.username ||
  url.password ||
  url.search ||
  url.hash ||
  url.pathname !== '/'
)
  throw Error('API_PROXY_TARGET должен содержать только HTTP(S)-адрес Go API без секретов и пути.');
const child = spawn(
  process.execPath,
  [
    fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url)),
    '--host',
    '127.0.0.1',
    '--port',
    '5173',
    '--strictPort',
    ...process.argv.slice(2),
  ],
  {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      API_PROXY_TARGET: url.origin,
      VITE_AUTH_MODE: 'real',
      VITE_AGENTS_MODE: 'real',
      VITE_API_MODE: 'real',
      VITE_MOCK_API: 'false',
      VITE_API_URL: '/api',
    },
  },
);
child.on('error', (error) => {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
