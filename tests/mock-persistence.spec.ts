import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function startServer(dataFile: string) {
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

test('mock API сохраняет сессию, проекты, диалоги, заявки, баланс и replay после перезапуска', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'faq-mock-persistence-'));
  const file = join(directory, 'state.json');
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    server = await startServer(file);
    const csrfResponse = await fetch(`${server.url}/api/v1/auth/csrf`);
    const preliminaryCookie = csrfResponse.headers.getSetCookie()[0].split(';')[0];
    const preliminary = await csrfResponse.json();
    const password = 'persistence-password-unique';
    const signup = await fetch(`${server.url}/api/v1/auth/register`, {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:5177',
        Cookie: preliminaryCookie,
        'X-CSRF-Token': preliminary.csrf_token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: 'persistence@example.com', password }),
    });
    expect(signup.status).toBe(201);
    const cookie = signup.headers.getSetCookie()[0].split(';')[0];
    const session = await signup.json();
    const headers = {
      Origin: 'http://127.0.0.1:5177',
      Cookie: cookie,
      'X-CSRF-Token': session.csrf_token,
      'Content-Type': 'application/json',
      'Idempotency-Key': 'persistence-key',
    };
    const payload = JSON.stringify({ name: 'Сохранённый проект', website: '', description: '' });
    const created = await fetch(`${server.url}/api/v1/agents`, {
      method: 'POST',
      headers,
      body: payload,
    });
    expect(created.status).toBe(201);
    const project = await created.json();
    const second = await fetch(`${server.url}/api/v1/agents`, {
      method: 'POST',
      headers: { ...headers, 'Idempotency-Key': 'another-key' },
      body: payload,
    });
    expect(second.status).toBe(201);
    const firstPage = await (
      await fetch(`${server.url}/api/v1/agents?limit=1`, { headers: { Cookie: cookie } })
    ).json();
    const dialogPath = `/api/v1/agents/${project.id}/conversations`;
    const dialogHeaders = { ...headers, 'Idempotency-Key': 'saved-dialog' };
    const dialog = await (
      await fetch(`${server.url}${dialogPath}`, { method: 'POST', headers: dialogHeaders })
    ).json();
    const messagePath = `/api/v1/agents/${project.id}/test-chat/messages`;
    const messageBody = JSON.stringify({
      conversation_id: dialog.id,
      message: 'Сохранённый вопрос',
      stream: false,
    });
    const messageHeaders = { ...headers, 'Idempotency-Key': 'saved-message' };
    const operation = await (
      await fetch(`${server.url}${messagePath}`, {
        method: 'POST',
        headers: messageHeaders,
        body: messageBody,
      })
    ).json();
    const catalog = await (
      await fetch(`${server.url}/api/v1/packages`, { headers: { Cookie: cookie } })
    ).json();
    const packageBody = JSON.stringify({ package_id: catalog.items[0].id });
    const packageHeaders = { ...headers, 'Idempotency-Key': 'saved-package' };
    const packageRequest = await (
      await fetch(`${server.url}/api/v1/package-requests`, {
        method: 'POST',
        headers: packageHeaders,
        body: packageBody,
      })
    ).json();
    const initialBalance = await (
      await fetch(`${server.url}/api/v1/packages/balance`, { headers: { Cookie: cookie } })
    ).json();
    expect(initialBalance.remaining_requests).toBe(25);
    const supportBody = JSON.stringify({
      category: 'technical',
      agent_id: project.id,
      description: 'Заявка, переживающая перезапуск',
    });
    const supportHeaders = { ...headers, 'Idempotency-Key': 'saved-support' };
    const support = await (
      await fetch(`${server.url}/api/v1/support/tickets`, {
        method: 'POST',
        headers: supportHeaders,
        body: supportBody,
      })
    ).json();
    const widgetPath = `/api/v1/agents/${project.id}/widget-settings`;
    const widgetInitial = await (
      await fetch(`${server.url}${widgetPath}`, { headers: { Cookie: cookie } })
    ).json();
    const widgetBody = JSON.stringify({
      ...widgetInitial.draft,
      name: 'Сохранённые настройки виджета',
    });
    const widgetHeaders = { ...headers, 'Idempotency-Key': 'saved-widget', 'If-Match': '"1"' };
    const widgetSaved = await (
      await fetch(`${server.url}${widgetPath}`, {
        method: 'PATCH',
        headers: widgetHeaders,
        body: widgetBody,
      })
    ).json();
    const auditBefore = await (
      await fetch(`${server.url}/api/v1/audit-events`, { headers: { Cookie: cookie } })
    ).json();
    expect(auditBefore.items).toHaveLength(5);
    await server.stop();
    server = undefined;
    expect(await readFile(file, 'utf8')).not.toContain(password);
    server = await startServer(file);
    const restored = await fetch(`${server.url}/api/v1/auth/session`, {
      headers: { Cookie: cookie },
    });
    expect(restored.status).toBe(200);
    expect((await restored.json()).identity).toEqual(session.identity);
    const list = await (
      await fetch(`${server.url}/api/v1/agents`, { headers: { Cookie: cookie } })
    ).json();
    expect(list.items).toHaveLength(2);
    expect(list.items.some((item: { id: string }) => item.id === project.id)).toBe(true);
    const next = await fetch(
      `${server.url}/api/v1/agents?limit=1&cursor=${encodeURIComponent(firstPage.next_cursor)}`,
      { headers: { Cookie: cookie } },
    );
    expect(next.status).toBe(200);
    expect((await next.json()).items[0].id).not.toBe(firstPage.items[0].id);
    const replay = await fetch(`${server.url}/api/v1/agents`, {
      method: 'POST',
      headers,
      body: payload,
    });
    expect(replay.status).toBe(201);
    expect((await replay.json()).id).toBe(project.id);
    const finalList = await (
      await fetch(`${server.url}/api/v1/agents`, { headers: { Cookie: cookie } })
    ).json();
    expect(finalList.items).toHaveLength(2);
    const dialogReplay = await fetch(`${server.url}${dialogPath}`, {
      method: 'POST',
      headers: dialogHeaders,
    });
    expect(dialogReplay.status).toBe(201);
    expect((await dialogReplay.json()).id).toBe(dialog.id);
    const messageReplay = await fetch(`${server.url}${messagePath}`, {
      method: 'POST',
      headers: messageHeaders,
      body: messageBody,
    });
    expect(messageReplay.status).toBe(202);
    expect(await messageReplay.json()).toEqual(operation);
    const messages = await (
      await fetch(`${server.url}/api/v1/conversations/${dialog.id}/messages`, {
        headers: { Cookie: cookie },
      })
    ).json();
    expect(messages.items).toHaveLength(1);
    expect(messages.items[0]).toMatchObject({
      question: 'Сохранённый вопрос',
      status: 'accepted',
      answer: null,
    });
    const requestReplay = await fetch(`${server.url}/api/v1/package-requests`, {
      method: 'POST',
      headers: packageHeaders,
      body: packageBody,
    });
    expect(requestReplay.status).toBe(201);
    expect((await requestReplay.json()).id).toBe(packageRequest.id);
    const savedRequests = await (
      await fetch(`${server.url}/api/v1/package-requests`, { headers: { Cookie: cookie } })
    ).json();
    expect(savedRequests.items).toHaveLength(1);
    const restoredBalance = await (
      await fetch(`${server.url}/api/v1/packages/balance`, { headers: { Cookie: cookie } })
    ).json();
    expect(restoredBalance).toEqual(initialBalance);
    const supportReplay = await fetch(`${server.url}/api/v1/support/tickets`, {
      method: 'POST',
      headers: supportHeaders,
      body: supportBody,
    });
    expect(supportReplay.status).toBe(201);
    expect(await supportReplay.json()).toEqual(support);
    const supportRestored = await (
      await fetch(`${server.url}/api/v1/support/tickets/${support.id}`, {
        headers: { Cookie: cookie },
      })
    ).json();
    expect(supportRestored).toEqual(support);
    const widgetRestored = await fetch(`${server.url}${widgetPath}`, {
      headers: { Cookie: cookie },
    });
    expect(widgetRestored.headers.get('etag')).toBe('"2"');
    expect(await widgetRestored.json()).toEqual(widgetSaved);
    const widgetReplay = await fetch(`${server.url}${widgetPath}`, {
      method: 'PATCH',
      headers: widgetHeaders,
      body: widgetBody,
    });
    expect(widgetReplay.status).toBe(200);
    expect(await widgetReplay.json()).toEqual(widgetSaved);
    const auditAfter = await (
      await fetch(`${server.url}/api/v1/audit-events`, { headers: { Cookie: cookie } })
    ).json();
    expect(auditAfter).toEqual(auditBefore);
  } finally {
    await server?.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
