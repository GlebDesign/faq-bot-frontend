import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';

const origin = 'http://127.0.0.1:5177';
test.use({ baseURL: origin });

async function authenticate(client: APIRequestContext, email?: string) {
  const csrf = await (await client.get('/api/v1/auth/csrf')).json();
  const response = await client.post(`/api/v1/auth/${email ? 'login' : 'register'}`, {
    headers: { Origin: origin, 'X-CSRF-Token': csrf.csrf_token },
    data: {
      email: email ?? `cabinet-${crypto.randomUUID()}@example.com`,
      password: 'demopassword',
    },
  });
  expect(response.ok()).toBe(true);
  return response.json();
}

async function mutate(
  client: APIRequestContext,
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  data?: unknown,
  key = crypto.randomUUID(),
) {
  const csrf = await (await client.get('/api/v1/auth/csrf')).json();
  return client.fetch(`/api/v1${path}`, {
    method,
    headers: { Origin: origin, 'X-CSRF-Token': csrf.csrf_token, 'Idempotency-Key': key },
    ...(data === undefined ? {} : { data }),
  });
}

async function createAgent(client: APIRequestContext) {
  const response = await mutate(client, 'POST', '/agents', {
    name: 'Проект кабинета',
    website: '',
    description: '',
  });
  expect(response.status()).toBe(201);
  return response.json();
}

test('HTTP-чат: повторы, точный текст, пагинация и scope пользователя/агента', async ({
  request,
  playwright,
}) => {
  await authenticate(request, 'demo@example.com');
  const agent = await createAgent(request);
  const path = `/agents/${agent.id}/conversations`;
  const creationKey = crypto.randomUUID();
  const first = await (await mutate(request, 'POST', path, undefined, creationKey)).json();
  expect((await mutate(request, 'POST', path, undefined, creationKey)).status()).toBe(201);
  const second = await (await mutate(request, 'POST', path)).json();
  const dialogs = await (await request.get(`/api/v1${path}`)).json();
  expect(dialogs.items).toHaveLength(2);
  const payload = { conversation_id: first.id, message: '  Вопрос с пробелами  ', stream: false };
  const key = crypto.randomUUID();
  const response = await mutate(
    request,
    'POST',
    `/agents/${agent.id}/test-chat/messages`,
    payload,
    key,
  );
  expect(response.status()).toBe(202);
  expect(response.headers()['retry-after']).toBe('1');
  const operation = await response.json();
  expect(
    await (
      await mutate(request, 'POST', `/agents/${agent.id}/test-chat/messages`, payload, key)
    ).json(),
  ).toEqual(operation);
  expect(
    (
      await mutate(
        request,
        'POST',
        `/agents/${agent.id}/test-chat/messages`,
        { ...payload, message: 'Другой вопрос' },
        key,
      )
    ).status(),
  ).toBe(409);
  await mutate(request, 'POST', `/agents/${agent.id}/test-chat/messages`, {
    ...payload,
    message: 'Второй вопрос',
  });
  const page = await (
    await request.get(`/api/v1/conversations/${first.id}/messages?limit=1`)
  ).json();
  expect(page.items).toHaveLength(1);
  expect(page.next_cursor).toEqual(expect.any(String));
  const next = await (
    await request.get(
      `/api/v1/conversations/${first.id}/messages?limit=1&cursor=${encodeURIComponent(page.next_cursor)}`,
    )
  ).json();
  expect(next.items[0].id).not.toBe(page.items[0].id);
  expect(
    [...page.items, ...next.items].find((item) => item.id === operation.message_id),
  ).toMatchObject({ question: payload.message, status: 'accepted', answer: null });
  expect(
    (
      await request.get(
        `/api/v1/conversations/${second.id}/messages?cursor=${encodeURIComponent(page.next_cursor)}`,
      )
    ).status(),
  ).toBe(400);
  const admin = await playwright.request.newContext({ baseURL: origin });
  const stranger = await playwright.request.newContext({ baseURL: origin });
  try {
    await authenticate(admin, 'admin@example.com');
    await authenticate(stranger);
    for (const client of [admin, stranger])
      expect((await client.get(`/api/v1/conversations/${first.id}/messages`)).status()).toBe(404);
    const ownList = await (await admin.get(`/api/v1${path}`)).json();
    expect(ownList.items).toEqual([]);
    expect((await stranger.get(`/api/v1${path}`)).status()).toBe(404);
  } finally {
    await admin.dispose();
    await stranger.dispose();
  }
  expect((await mutate(request, 'DELETE', `/agents/${agent.id}`)).status()).toBe(202);
  expect((await request.get(`/api/v1/conversations/${first.id}/messages`)).status()).toBe(404);
  expect((await mutate(request, 'POST', path, undefined, creationKey)).status()).toBe(404);
});

test('HTTP-пакеты: trial, заявка, решение оператора и однократное начисление', async ({
  request,
  playwright,
}) => {
  await authenticate(request);
  const catalog = await (await request.get('/api/v1/packages?limit=1')).json();
  const pack = catalog.items[0];
  expect(catalog.next_cursor).toEqual(expect.any(String));
  const balance = async () => (await request.get('/api/v1/packages/balance')).json();
  expect((await balance()).remaining_requests).toBe(25);
  const key = crypto.randomUUID();
  const item = await (
    await mutate(request, 'POST', '/package-requests', { package_id: pack.id }, key)
  ).json();
  expect(
    await (await mutate(request, 'POST', '/package-requests', { package_id: pack.id }, key)).json(),
  ).toEqual(item);
  expect((await balance()).remaining_requests).toBe(25);
  const decision = {
    status: 'approved',
    basis: { kind: 'external_order', order_id: `ORD-${crypto.randomUUID()}` },
  };
  expect(
    (await mutate(request, 'PATCH', `/platform/package-requests/${item.id}`, decision)).status(),
  ).toBe(403);
  const operator = await playwright.request.newContext({ baseURL: origin });
  try {
    await authenticate(operator, 'operator@example.com');
    const decisionKey = crypto.randomUUID();
    const approved = await mutate(
      operator,
      'PATCH',
      `/platform/package-requests/${item.id}`,
      decision,
      decisionKey,
    );
    expect(approved.status()).toBe(200);
    expect(await approved.json()).toMatchObject({ status: 'approved', replayed: false });
    expect(
      await (
        await mutate(
          operator,
          'PATCH',
          `/platform/package-requests/${item.id}`,
          decision,
          decisionKey,
        )
      ).json(),
    ).toMatchObject({ status: 'approved', replayed: true });
    expect((await balance()).remaining_requests).toBe(25 + pack.requests);
    expect(
      (
        await mutate(
          operator,
          'PATCH',
          `/platform/package-requests/${item.id}`,
          { status: 'rejected', reason: 'invalid_request' },
          decisionKey,
        )
      ).status(),
    ).toBe(409);
    expect((await mutate(request, 'DELETE', `/package-requests/${item.id}`)).status()).toBe(409);
    const rejected = await (
      await mutate(request, 'POST', '/package-requests', { package_id: pack.id })
    ).json();
    const rejection = await mutate(operator, 'PATCH', `/platform/package-requests/${rejected.id}`, {
      status: 'rejected',
      reason: 'order_unconfirmed',
    });
    expect(await rejection.json()).toMatchObject({
      status: 'rejected',
      reason: 'order_unconfirmed',
    });
    expect((await balance()).remaining_requests).toBe(25 + pack.requests);
    const cancelled = await (
      await mutate(request, 'POST', '/package-requests', { package_id: pack.id })
    ).json();
    for (let i = 0; i < 2; i++)
      expect(
        await (await mutate(request, 'DELETE', `/package-requests/${cancelled.id}`)).json(),
      ).toMatchObject({ status: 'cancelled' });
    expect((await balance()).remaining_requests).toBe(25 + pack.requests);
    expect(await (await request.get('/api/v1/package-requests')).json()).toMatchObject({
      items: expect.any(Array),
      next_cursor: null,
    });
    expect((await operator.get(`/api/v1/package-requests/${item.id}`)).status()).toBe(404);
  } finally {
    await operator.dispose();
  }
});

test('HTTP-кабинет: member видит только каталог, mutations проверяют CSRF и тело', async ({
  request,
}) => {
  expect((await request.get('/api/v1/packages')).status()).toBe(401);
  await authenticate(request, 'member@example.com');
  expect((await request.get('/api/v1/packages')).status()).toBe(200);
  for (const path of ['/packages/balance', '/package-requests'])
    expect((await request.get(`/api/v1${path}`)).status()).toBe(403);
  expect(
    (
      await mutate(request, 'POST', '/agents/00000000-0000-4000-8000-000000000001/conversations')
    ).status(),
  ).toBe(403);
  await authenticate(request);
  const agent = await createAgent(request);
  const path = `/agents/${agent.id}/conversations`;
  expect(
    (
      await request.post(`/api/v1${path}`, {
        headers: { Origin: origin, 'Idempotency-Key': crypto.randomUUID() },
      })
    ).status(),
  ).toBe(403);
  expect((await mutate(request, 'POST', path, {})).status()).toBe(400);
  const dialog = await (await mutate(request, 'POST', path)).json();
  for (const data of [
    { conversation_id: dialog.id, message: 'Вопрос', stream: true },
    { conversation_id: dialog.id, message: '\u0085', stream: false },
    { conversation_id: dialog.id, message: '😀'.repeat(4001), stream: false },
    { conversation_id: dialog.id, message: 'Вопрос', stream: false, account_id: 'foreign' },
  ])
    expect(
      (await mutate(request, 'POST', `/agents/${agent.id}/test-chat/messages`, data)).status(),
    ).toBe(400);
  expect(
    (
      await mutate(request, 'POST', `/agents/${agent.id}/test-chat/messages`, {
        conversation_id: dialog.id,
        message: '😀'.repeat(4000),
        stream: false,
      })
    ).status(),
  ).toBe(202);
  expect((await request.get(`/api/v1${path}?account_id=foreign`)).status()).toBe(400);
});

test('кабинет без Go: чат, заявки и оформление списков на телефоне', async ({ page }) => {
  await authenticate(page.request);
  const agent = await createAgent(page.request);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`/#/app/projects/${agent.id}/test`);
  await expect(page.getByText('Создайте диалог, чтобы задать вопрос.')).toBeVisible();
  await page.getByRole('button', { name: 'Новый диалог', exact: true }).click();
  await page.getByRole('textbox', { name: 'Тестовый вопрос' }).fill('Какие сроки доставки?');
  await page.getByRole('button', { name: 'Отправить', exact: true }).click();
  await expect(page.getByText('Запрос принят. Ожидаем ответ…')).toBeVisible();
  await page.reload();
  await expect(page.getByText('Какие сроки доставки?', { exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Проверить ответ', exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: 'Диалог', exact: true }).click();
  await expect(page.getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.goto('/#/app/tokens');
  await expect(page.locator('main')).toContainText('25');
  await page.getByRole('button', { name: 'Подать заявку', exact: true }).first().click();
  await expect(page.getByText('На рассмотрении', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Отменить заявку', exact: true }).click();
  await expect(page.getByText('Отменена', { exact: true })).toBeVisible();
  await page.goto('/#/app/platform/package-requests');
  await page.getByRole('combobox', { name: 'Действие', exact: true }).click();
  await page.getByRole('option', { name: 'Выдать пакет вручную', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Код выдачи', exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: 'Код выдачи', exact: true }).focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('option', { name: 'Демо', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('option', { name: 'Поддержка', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: 'Код выдачи', exact: true })).toContainText(
    'Поддержка',
  );
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
});
