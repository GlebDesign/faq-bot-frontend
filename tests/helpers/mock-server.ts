import { spawn } from 'node:child_process';

export async function startServer(dataFile: string) {
  const child = spawn(process.execPath, ['mock/server.mjs'], {
    env: {
      ...process.env,
      MOCK_API_PORT: '0',
      MOCK_AUTH_ORIGIN: 'http://127.0.0.1:5177',
      MOCK_DATA_FILE: dataFile,
      MOCK_API_EPHEMERAL: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('Mock API did not start'));
    }, 10000);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Mock API exited before readiness: ${code}`));
    });
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
      const match = /Mock API: (http:\/\/[^\s]+)/.exec(output);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
  });
  return {
    url,
    stop: () =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null) {
          resolve();
          return;
        }
        child.once('exit', () => resolve());
        child.kill('SIGTERM');
      }),
  };
}
