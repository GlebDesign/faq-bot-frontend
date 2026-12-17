import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
const origin = 'http://127.0.0.1:5177';
test.use({ baseURL: origin });
async function login(client: APIRequestContext, email = 'company@example.com') {
  const { csrf_token } = await (await client.get('/api/v1/auth/csrf')).json();
  const response = await client.post('/api/v1/auth/login', {
    headers: { Origin: origin, 'X-CSRF-Token': csrf_token },
    data: { email, password: 'demopassword' },
  });
  expect(response.status()).toBe(200);
  return response.json();
}
async function mutate(
  client: APIRequestContext,
  path: string,
  data: unknown,
  key = crypto.randomUUID(),
  method = 'PATCH',
) {
  const { csrf_token } = await (await client.get('/api/v1/auth/csrf')).json();
  return client.fetch('/api/v1' + path, {
    method,
    headers: { Origin: origin, 'X-CSRF-Token': csrf_token, 'Idempotency-Key': key },
    data,
  });
}
async function session(client: APIRequestContext, publicId = 'demo-faq') {
  const response = await client.post('/api/v1/widget/sessions', {
    headers: { Origin: origin },
    data: { agent_public_id: publicId },
  });
  expect(response.status()).toBe(201);
  return response.json();
}
async function message(
  client: APIRequestContext,
  s: Record<string, string>,
  text = 'Как связаться с менеджером?',
) {
  const response = await client.post('/api/v1/widget/messages', {
    headers: {
      Origin: origin,
      Authorization: `Bearer ${s.session_token}`,
      'Idempotency-Key': crypto.randomUUID(),
    },
    data: { conversation_id: s.conversation_id, message: text, stream: false },
  });
  expect(response.status()).toBe(200);
  return response.json();
}
async function contact(
  client: APIRequestContext,
  s: Record<string, string>,
  messageId: string,
  email: string,
  key = crypto.randomUUID(),
  extra = {},
) {
  return client.post(`/api/v1/widget/conversations/${s.conversation_id}/contact-requests`, {
    headers: { Origin: origin, Authorization: `Bearer ${s.session_token}`, 'Idempotency-Key': key },
    data: {
      message_id: messageId,
      contact: email,
      consent: true,
      consent_version: s.consent_version,
      ...extra,
    },
  });
}
async function openForm(page: import('@playwright/test').Page) {
  await page.goto('/#/widget/demo-faq');
  await page.getByRole('button', { name: 'Открыть чат', exact: true }).click();
  await page.getByRole('textbox', { name: 'Сообщение в виджете' }).fill('Нужна помощь по заказу');
  await page.getByRole('button', { name: 'Отправить сообщение', exact: true }).click();
  await page.getByRole('button', { name: 'Связаться со специалистом' }).click();
}

test('HTTP: заявка, согласие, точный replay и изоляция visitor session', async ({
  request,
  playwright,
}) => {
  const s = await session(request);
  const m = await message(request, s);
  const email = `scope-${crypto.randomUUID()}@example.com`;
  expect(
    (
      await contact(request, s, m.message_id, email, crypto.randomUUID(), { consent: false })
    ).status(),
  ).toBe(400);
  expect(
    (
      await contact(request, s, m.message_id, email, crypto.randomUUID(), {
        consent_version: 'old',
      })
    ).status(),
  ).toBe(422);
  expect((await contact(request, s, m.message_id, 'bad@localhost')).status()).toBe(400);
  expect(
    (
      await contact(request, s, m.message_id, email, crypto.randomUUID(), {
        account_id: 'injected',
      })
    ).status(),
  ).toBe(400);
  const other = await session(request);
  const secondAgent = await session(request, 'demo-faq-2');
  expect((await contact(request, other, m.message_id, email)).status()).toBe(404);
  expect((await contact(request, secondAgent, m.message_id, email)).status()).toBe(404);
  expect(
    (
      await request.post(`/api/v1/widget/conversations/${s.conversation_id}/contact-requests`, {
        headers: { Origin: origin },
        data: { message_id: m.message_id, contact: email, consent: true, consent_version: 'v1' },
      })
    ).status(),
  ).toBe(401);
  const key = crypto.randomUUID();
  const response = await contact(request, s, m.message_id, email, key);
  expect(response.status()).toBe(201);
  const receipt = await response.json();
  expect(receipt).toEqual({ request_id: expect.any(String), status: 'received' });
  expect(JSON.stringify(receipt)).not.toContain(email);
  expect(await (await contact(request, s, m.message_id, email, key)).json()).toEqual(receipt);
  expect((await contact(request, s, m.message_id, 'different@example.com', key)).status()).toBe(
    409,
  );
  expect((await contact(request, s, m.message_id, email)).status()).toBe(409);
  const histories = await request.get('/api/v1/widget/messages', {
    headers: { Authorization: `Bearer ${other.session_token}` },
  });
  expect((await histories.json()).items).toHaveLength(0);
  expect(
    (
      await request.get('/api/v1/widget/messages?conversation_id=' + s.conversation_id, {
        headers: { Authorization: `Bearer ${s.session_token}` },
      })
    ).status(),
  ).toBe(400);
  await login(request);
  const detail = await (await request.get('/api/v1/contact-requests/' + receipt.request_id)).json();
  expect(detail).toMatchObject({ contact: email, status: 'new', message_id: m.message_id });
  const foreign = await playwright.request.newContext({ baseURL: origin });
  await login(foreign, 'demo@example.com');
  expect((await foreign.get('/api/v1/contact-requests/' + receipt.request_id)).status()).toBe(404);
  await foreign.dispose();
});
test('HTTP: права компании, переходы статусов, курсор и лимит посетителя', async ({
  request,
  playwright,
}) => {
  const s = await session(request);
  let receiptId = '';
  for (let i = 0; i < 3; i++) {
    const m = await message(request, s, 'Вопрос ' + i);
    const response = await contact(
      request,
      s,
      m.message_id,
      `paging-${crypto.randomUUID()}@example.com`,
    );
    expect(response.status()).toBe(201);
    receiptId = (await response.json()).request_id;
  }
  const fourth = await message(request, s, 'Четвёртый вопрос');
  expect((await contact(request, s, fourth.message_id, 'fourth@example.com')).status()).toBe(429);
  await login(request);
  const path = '/contact-requests/' + receiptId;
  const key = crypto.randomUUID();
  expect((await mutate(request, path, { status: 'in_progress' }, key)).status()).toBe(200);
  expect((await mutate(request, path, { status: 'closed' })).status()).toBe(200);
  expect((await (await mutate(request, path, { status: 'in_progress' }, key)).json()).status).toBe(
    'in_progress',
  );
  expect((await mutate(request, path, { status: 'in_progress' })).status()).toBe(409);
  const page = await (await request.get('/api/v1/contact-requests?limit=1')).json();
  expect(page.items).toHaveLength(1);
  expect(page.next_cursor).toEqual(expect.any(String));
  const next = await (
    await request.get(
      '/api/v1/contact-requests?limit=1&cursor=' + encodeURIComponent(page.next_cursor),
    )
  ).json();
  expect(next.items[0].id).not.toBe(page.items[0].id);
  const member = await playwright.request.newContext({ baseURL: origin });
  await login(member, 'company-member@example.com');
  expect((await member.get('/api/v1' + path)).status()).toBe(200);
  expect((await mutate(member, path, { status: 'closed' })).status()).toBe(403);
  expect(
    (
      await request.patch('/api/v1' + path, {
        headers: { Origin: origin, 'Idempotency-Key': crypto.randomUUID() },
        data: { status: 'closed' },
      })
    ).status(),
  ).toBe(403);
  await login(member, 'demo@example.com');
  expect(
    (
      await member.get('/api/v1/contact-requests?cursor=' + encodeURIComponent(page.next_cursor))
    ).status(),
  ).toBe(400);
  await member.dispose();
});
test('Виджет → кабинет: email, явное согласие, статусы и мобильный экран', async ({
  page,
  context,
}) => {
  await login(context.request);
  const email = `flow-${crypto.randomUUID()}@example.com`;
  const requests: import('@playwright/test').Request[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/widget/')) requests.push(r);
  });
  await openForm(page);
  await expect(page.getByLabel('Ваше имя')).toHaveCount(0);
  const consent = page.getByRole('checkbox');
  await expect(consent).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Оставить заявку', exact: true })).toBeDisabled();
  await page.getByLabel('Почта для связи').fill(email);
  await consent.check();
  await page.getByRole('button', { name: 'Оставить заявку', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Заявка принята');
  const sent = requests.find(
    (r) => r.method() === 'POST' && r.url().includes('/contact-requests'),
  )!;
  expect(Object.keys(sent.postDataJSON()).sort()).toEqual(
    ['message_id', 'contact', 'consent', 'consent_version'].sort(),
  );
  expect(sent.headers().authorization).toMatch(/^Bearer /);
  expect(sent.headers().cookie).toBeUndefined();
  expect(sent.headers()['x-csrf-token']).toBeUndefined();
  expect(sent.url()).not.toContain(email);
  await expect(page.getByRole('textbox', { name: 'Сообщение в виджете' })).toHaveValue('');
  await page.goto('/#/app/contact-requests');
  await page.getByRole('textbox', { name: 'Поиск по почте или проекту' }).fill(email);
  await expect(page.locator('.contact-requests__row')).toHaveCount(1);
  await expect(page.locator('.contact-requests__details')).toContainText(email);
  await page.getByRole('button', { name: 'Взять в работу', exact: true }).click();
  await expect(page.locator('.contact-requests__details .ticket-status')).toHaveText('В работе');
  await page.getByRole('button', { name: 'Закрыть заявку', exact: true }).click();
  await expect(page.locator('.contact-requests__details .ticket-status')).toHaveText('Закрыта');
  await page.screenshot({ path: '/tmp/faq-contacts-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.contact-requests__row').click();
  await expect(page.locator('.contact-requests__details')).toBeVisible();
  await page.getByRole('button', { name: 'К заявкам', exact: true }).click();
  await expect(page.locator('.contact-requests__list')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: '/tmp/faq-contacts-mobile.png', fullPage: true });
});
test('Заявка посетителя: потеря ответа, повтор после reload и одна запись в кабинете', async ({
  page,
  context,
}) => {
  await login(context.request);
  const email = `retry-${crypto.randomUUID()}@example.com`;
  await openForm(page);
  let lost = false;
  const keys: string[] = [];
  await page.route('**/widget/conversations/*/contact-requests', async (route) => {
    keys.push(route.request().headers()['idempotency-key']);
    if (!lost) {
      lost = true;
      await route.fetch();
      await route.abort('failed');
    } else await route.continue();
  });
  await page.getByLabel('Почта для связи').fill(email);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Оставить заявку', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Открыть чат', exact: true }).click();
  await page.getByRole('button', { name: 'Связаться со специалистом' }).click();
  await expect(page.getByLabel('Почта для связи')).toHaveValue(email);
  await expect(page.getByLabel('Почта для связи')).toBeDisabled();
  await page.getByRole('button', { name: 'Повторить отправку заявки' }).click();
  await expect(page.getByRole('status')).toContainText('Заявка принята');
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  const list = await (await context.request.get('/api/v1/contact-requests')).json();
  expect(list.items.filter((item: { contact?: string }) => item.contact === email)).toHaveLength(1);
  expect(
    await page.evaluate(
      () =>
        Object.entries(sessionStorage).filter(([key]) => key.startsWith('faq-visitor-contact:'))
          .length,
    ),
  ).toBe(0);
});
test('Согласие изменилось: 422 не создаёт заявку, отказ возвращает в чат', async ({ page }) => {
  await openForm(page);
  await page.getByRole('button', { name: 'Вернуться к чату' }).click();
  await expect(page.getByLabel('Почта для связи')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Сообщение в виджете' })).toBeEnabled();
  await page.getByRole('button', { name: 'Связаться со специалистом' }).click();
  await page.route('**/widget/conversations/*/contact-requests', (route) =>
    route.fulfill({
      status: 422,
      contentType: 'application/json',
      body: JSON.stringify({ code: 'consent_required', message: 'Consent changed' }),
    }),
  );
  await page.getByLabel('Почта для связи').fill('consent@example.com');
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Оставить заявку', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Текст согласия изменился');
  await expect(page.getByRole('checkbox')).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Начать новый диалог' })).toBeVisible();
  await expect(page.getByText('Заявка принята.', { exact: false })).toHaveCount(0);
});
test('Кабинет: 404 детали не показывает старый контакт, member без смены статуса', async ({
  page,
  context,
}) => {
  const s = await session(context.request);
  const m = await message(context.request, s);
  const email = `detail-${crypto.randomUUID()}@example.com`;
  const receipt = await (await contact(context.request, s, m.message_id, email)).json();
  await login(context.request, 'company-member@example.com');
  await page.goto('/#/app/contact-requests');
  await page.getByRole('textbox', { name: 'Поиск по почте или проекту' }).fill(email);
  await expect(page.locator('.contact-requests__details')).toContainText(email);
  await expect(page.getByRole('button', { name: 'Взять в работу', exact: true })).toHaveCount(0);
  await page.route('**/api/v1/contact-requests/' + receipt.request_id, (route) =>
    route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ code: 'not_found', message: 'Not found' }),
    }),
  );
  await page.getByRole('button', { name: 'Обновить', exact: true }).click();
  await expect(page.locator('.contact-requests__details [role=alert]')).toBeVisible();
  await expect(page.locator('.contact-requests__details')).not.toContainText(email);
});
test('Оператор поддержки: серверные права и повтор изменения после обрыва', async ({
  page,
  context,
}) => {
  await login(context.request);
  const created = await mutate(
    context.request,
    '/support/tickets',
    { category: 'technical', agent_id: null, description: 'Проверка оператора' },
    crypto.randomUUID(),
    'POST',
  );
  const ticket = await created.json();
  await page.goto('/#/app/platform/support');
  await page.getByLabel('ID заявки поддержки').fill(ticket.id);
  await page.getByRole('button', { name: 'Изменить статус', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('права оператора');
  await expect(page.getByRole('heading', { name: 'Результат операции' })).toHaveCount(0);
  await login(context.request, 'operator@example.com');
  await page.reload();
  await page.getByLabel('ID заявки поддержки').fill(ticket.id);
  let lost = false;
  const keys: string[] = [];
  await page.route('**/platform/support/tickets/*', async (route) => {
    keys.push(route.request().headers()['idempotency-key']);
    if (!lost) {
      lost = true;
      await route.fetch();
      await route.abort('failed');
    } else await route.continue();
  });
  await page.getByRole('button', { name: 'Изменить статус', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('ID заявки поддержки')).toHaveValue(ticket.id);
  await page.getByRole('button', { name: 'Повторить изменение статуса' }).click();
  await expect(page.getByRole('heading', { name: 'Результат операции' })).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  await login(context.request);
  const detail = await (await context.request.get('/api/v1/support/tickets/' + ticket.id)).json();
  expect(detail.history.map((item: { status: string }) => item.status)).toEqual([
    'open',
    'in_progress',
  ]);
});

test('Кабинет: потерянный PATCH сохраняет ключ, replay показывает актуальный статус', async ({
  page,
  context,
}) => {
  const s = await session(context.request);
  const m = await message(context.request, s);
  const email = `patch-${crypto.randomUUID()}@example.com`;
  const receipt = await (await contact(context.request, s, m.message_id, email)).json();
  await login(context.request);
  await page.goto('/#/app/contact-requests');
  await page.getByRole('textbox', { name: 'Поиск по почте или проекту' }).fill(email);
  await expect(page.locator('.contact-requests__details')).toContainText(email);
  let lost = false;
  const keys: string[] = [];
  await page.route('**/api/v1/contact-requests/' + receipt.request_id, async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    keys.push(route.request().headers()['idempotency-key']);
    if (!lost) {
      lost = true;
      await route.fetch();
      await route.abort('failed');
    } else await route.continue();
  });
  await page.getByRole('button', { name: 'Взять в работу', exact: true }).click();
  await expect(page.locator('.contact-requests__details [role=alert]')).toBeVisible();
  await page.reload();
  await page.getByRole('textbox', { name: 'Поиск по почте или проекту' }).fill(email);
  await expect(page.getByRole('button', { name: 'Повторить изменение статуса' })).toBeVisible();
  expect(
    (
      await mutate(context.request, '/contact-requests/' + receipt.request_id, { status: 'closed' })
    ).status(),
  ).toBe(200);
  await page.getByRole('button', { name: 'Повторить изменение статуса' }).click();
  await expect(page.locator('.contact-requests__details .ticket-status')).toHaveText('Закрыта');
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
});
test('Кабинет: недоступный API и отсутствие contact не подменяются локальными данными', async ({
  page,
  context,
}) => {
  await login(context.request);
  await page.route('**/api/v1/contact-requests?**', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ code: 'unavailable', message: 'Сервис временно недоступен' }),
    }),
  );
  await page.goto('/#/app/contact-requests');
  await expect(page.locator('.contact-requests__list [role=alert]')).toContainText(
    'временно недоступен',
  );
  await expect(page.locator('.contact-requests__row')).toHaveCount(0);
  const item = {
    id: 'retained_lead',
    agent_id: '00000000-0000-4000-8000-000000000301',
    conversation_id: 'retained_conversation',
    message_id: 'retained_message',
    consent_version: 'v1',
    status: 'closed',
    created_at: '2026-01-01T00:00:00Z',
  };
  await page.unroute('**/api/v1/contact-requests?**');
  await page.route('**/api/v1/contact-requests?**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [item], next_cursor: null }),
    }),
  );
  await page.route('**/api/v1/contact-requests/retained_lead', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(item) }),
  );
  await page.getByRole('button', { name: 'Повторить загрузку', exact: true }).click();
  await expect(page.locator('.contact-requests__details')).toContainText(
    'Контакт больше недоступен',
  );
  await expect(page.locator('.contact-requests__details a[href^="mailto:"]')).toHaveCount(0);
});
test('Внешний виджет: заявка из iframe, мобильный размер и закрытие при недоступном API', async ({
  page,
  context,
}) => {
  const { createServer } = await import('node:http');
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(
      `<html><body><h1>Сайт компании</h1><script src="${origin}/loader.js" data-agent="demo-faq" defer></script></body></html>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  try {
    await login(context.request);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`http://127.0.0.1:${port}`);
    await page.getByRole('button', { name: 'Открыть FAQ-бот' }).click();
    const widget = page.frameLocator('iframe[title="FAQ-бот"]');
    await widget.getByRole('textbox', { name: 'Сообщение в виджете' }).fill('Нужна консультация');
    await widget.getByRole('button', { name: 'Отправить сообщение', exact: true }).click();
    await widget.getByRole('button', { name: 'Связаться со специалистом' }).click();
    await widget.getByLabel('Почта для связи').fill(`iframe-${crypto.randomUUID()}@example.com`);
    await widget.getByRole('checkbox').check();
    await widget.getByRole('button', { name: 'Оставить заявку', exact: true }).click();
    await expect(widget.getByRole('status')).toContainText('Заявка принята');
    const frame = page.frames().find((frame) => frame.url().includes('#/widget/demo-faq'))!;
    expect(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: '/tmp/faq-contact-widget-mobile.png', fullPage: true });
    await widget.getByRole('button', { name: 'Закрыть виджет' }).click();
    await expect(page.locator('iframe')).toBeHidden();
    await page.route('**/api/v1/widget/sessions', (route) =>
      route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'unavailable', message: 'Чат временно недоступен' }),
      }),
    );
    await frame.evaluate(() => sessionStorage.clear());
    await page.reload();
    await page.getByRole('button', { name: 'Открыть FAQ-бот' }).click();
    await expect(widget.getByRole('alert')).toContainText('недоступен');
    await widget.getByRole('button', { name: 'Закрыть виджет' }).click();
    await expect(page.locator('iframe')).toBeHidden();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Loader: опубликованное оформление, безопасные сообщения, маленький экран и Escape', async ({
  page,
}) => {
  const { createServer } = await import('node:http');
  const server = createServer((_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    // A plain head script and a duplicate installation must still produce one widget.
    res.end(
      `<html><head><meta name="viewport" content="width=device-width,initial-scale=1"><script src="${origin}/loader.js" data-agent="demo-faq"></script></head><body><h1>Сайт компании</h1><script src="${origin}/loader.js" data-agent="demo-faq" defer></script></body></html>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  try {
    await page.setViewportSize({ width: 360, height: 400 });
    await page.addInitScript(() => {
      (window as Window & { readyMessages?: unknown[] }).readyMessages = [];
      addEventListener('message', (event) => {
        if (event.data?.type === 'faq:ready')
          (window as Window & { readyMessages: unknown[] }).readyMessages.push(event.data);
      });
    });
    await page.route('**/api/v1/widget/sessions', async (route) => {
      const response = await route.fetch();
      const value = await response.json();
      value.widget_config = {
        ...value.widget_config,
        primary_color: '#123456',
        font_family: 'Arial',
        font_size: 20,
        button_shape: 'square',
        icon_id: 'help',
        position: 'bottom_left',
        offset_x: 64,
        offset_y: 64,
        button_label: 'Напишите нам',
      };
      await route.fulfill({ response, json: value });
    });
    await page.goto(`http://127.0.0.1:${port}`);
    const launcher = page.getByRole('button', { name: 'Открыть FAQ-бот' });
    await expect(launcher).toHaveAttribute('data-icon', 'help');
    await expect(launcher).toHaveCSS('background-color', 'rgb(18, 52, 86)');
    await expect(launcher).toHaveCSS('border-radius', '0px');
    await expect(launcher).toHaveText('Напишите нам');
    expect(
      await launcher.locator('svg').evaluate((node) => node.previousElementSibling?.textContent),
    ).toBe('Напишите нам');
    expect(await page.locator('#faq-widget-root').count()).toBe(1);
    const messages = await page.evaluate(() =>
      JSON.stringify((window as Window & { readyMessages?: unknown[] }).readyMessages),
    );
    expect(messages).not.toContain('session_token');
    expect(messages).not.toContain('csrf_token');
    await page.evaluate(() =>
      window.postMessage(
        { type: 'faq:ready', agent: 'demo-faq', config: { primary_color: '#ffffff' } },
        '*',
      ),
    );
    await expect(launcher).toHaveCSS('background-color', 'rgb(18, 52, 86)');
    await launcher.click();
    const box = await page.locator('iframe').boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(360);
    expect(box!.y + box!.height).toBeLessThanOrEqual(400);
    const widget = page.frameLocator('iframe');
    await widget.getByRole('textbox', { name: 'Сообщение в виджете' }).press('Escape');
    await expect(page.locator('iframe')).toBeHidden();
    await expect(launcher).toBeFocused();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
