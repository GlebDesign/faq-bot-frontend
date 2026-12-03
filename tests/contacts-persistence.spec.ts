import { expect, test } from '@playwright/test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from './helpers/mock-server';

test('Заявки: сохранение, replay после изменения согласия и удаление email через 30 дней', async ({
  playwright,
}) => {
  const directory = await mkdtemp(join(tmpdir(), 'faq-contacts-retention-'));
  const file = join(directory, 'state.json');
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  let client: Awaited<ReturnType<typeof playwright.request.newContext>> | undefined;
  try {
    server = await startServer(file);
    client = await playwright.request.newContext({
      baseURL: server.url,
      extraHTTPHeaders: { Origin: 'http://127.0.0.1:5177' },
    });
    const { csrf_token } = await (await client.get('/api/v1/auth/csrf')).json();
    const logged = await client.post('/api/v1/auth/login', {
      headers: { 'X-CSRF-Token': csrf_token },
      data: { email: 'company@example.com', password: 'demopassword' },
    });
    expect(logged.status()).toBe(200);
    const identity = await logged.json();
    const visitor = await (
      await client.post('/api/v1/widget/sessions', { data: { agent_public_id: 'demo-faq' } })
    ).json();
    const bearer = { Authorization: `Bearer ${visitor.session_token}` };
    const message = await (
      await client.post('/api/v1/widget/messages', {
        headers: { ...bearer, 'Idempotency-Key': 'saved-question' },
        data: {
          conversation_id: visitor.conversation_id,
          message: 'Прошу связаться',
          stream: false,
        },
      })
    ).json();
    const path = `/api/v1/widget/conversations/${visitor.conversation_id}/contact-requests`;
    const contact = 'private-retention@example.com';
    const input = {
      message_id: message.message_id,
      contact,
      consent: true,
      consent_version: visitor.consent_version,
    };
    const create = await client.post(path, {
      headers: { ...bearer, 'Idempotency-Key': 'saved-contact' },
      data: input,
    });
    expect(create.status()).toBe(201);
    const receipt = await create.json();
    const patchHeaders = { 'X-CSRF-Token': identity.csrf_token, 'Idempotency-Key': 'saved-status' };
    const patched = await client.patch('/api/v1/contact-requests/' + receipt.request_id, {
      headers: patchHeaders,
      data: { status: 'in_progress' },
    });
    expect(patched.status()).toBe(200);
    expect((await patched.json()).contact).toBe(contact);
    const storageState = await client.storageState();
    await client.dispose();
    client = undefined;
    await server.stop();
    server = undefined;
    const state = JSON.parse(await readFile(file, 'utf8'));
    expect(JSON.stringify(state.replays)).not.toContain(contact);
    expect(JSON.stringify(state.auditEvents)).not.toContain(contact);
    state.contactRequests.find(
      (item: { id: string }) => item.id === receipt.request_id,
    ).created_at = new Date(Date.now() - 31 * 86400000).toISOString();
    for (const session of Object.values(state.visitorSessions) as { consentVersion: string }[])
      session.consentVersion = 'v2';
    await writeFile(file, JSON.stringify(state));
    server = await startServer(file);
    client = await playwright.request.newContext({
      baseURL: server.url,
      storageState,
      extraHTTPHeaders: { Origin: 'http://127.0.0.1:5177' },
    });
    const replay = await client.post(path, {
      headers: { ...bearer, 'Idempotency-Key': 'saved-contact' },
      data: input,
    });
    expect(replay.status()).toBe(201);
    expect(await replay.json()).toEqual(receipt);
    const replayStatus = await client.patch('/api/v1/contact-requests/' + receipt.request_id, {
      headers: patchHeaders,
      data: { status: 'in_progress' },
    });
    expect(replayStatus.status()).toBe(200);
    const dto = await replayStatus.json();
    expect(dto.status).toBe('in_progress');
    expect(dto).not.toHaveProperty('contact');
    const current = await (
      await client.get('/api/v1/contact-requests/' + receipt.request_id)
    ).json();
    expect(current).not.toHaveProperty('contact');
    const list = await (await client.get('/api/v1/contact-requests')).json();
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).not.toHaveProperty('contact');
    expect(await readFile(file, 'utf8')).not.toContain(contact);
  } finally {
    await client?.dispose();
    await server?.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
