import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
const origin = 'http://127.0.0.1:5177';
test.use({ baseURL: origin });
async function auth(client: APIRequestContext, email?: string) {
  const { csrf_token } = await (await client.get('/api/v1/auth/csrf')).json();
  const response = await client.post(`/api/v1/auth/${email ? 'login' : 'register'}`, {
    headers: { Origin: origin, 'X-CSRF-Token': csrf_token },
    data: {
      email: email ?? `support-${crypto.randomUUID()}@example.com`,
      password: 'demopassword',
    },
  });
  expect(response.ok()).toBe(true);
  return response.json();
}
async function mutate(
  client: APIRequestContext,
  path: string,
  data: unknown,
  key = crypto.randomUUID(),
  method = 'POST',
) {
  const { csrf_token } = await (await client.get('/api/v1/auth/csrf')).json();
  return client.fetch(`/api/v1${path}`, {
    method,
    headers: { Origin: origin, 'X-CSRF-Token': csrf_token, 'Idempotency-Key': key },
    data,
  });
}
const input = {
  category: 'technical',
  agent_id: null,
  description: 'Виджет не открывается\n\nПосле подключения на сайт.',
};
test('Поддержка: идемпотентность, tenant scope, история и полномочия оператора', async ({
  request,
  playwright,
}) => {
  const owner = await auth(request);
  const key = crypto.randomUUID();
  const first = await mutate(request, '/support/tickets', input, key);
  expect(first.status()).toBe(201);
  const ticket = await first.json();
  expect(await (await mutate(request, '/support/tickets', input, key)).json()).toEqual(ticket);
  expect(
    (
      await mutate(request, '/support/tickets', { ...input, description: 'Иная проблема' }, key)
    ).status(),
  ).toBe(409);
  expect(
    (await mutate(request, '/support/tickets', { ...input, title: 'Не часть контракта' })).status(),
  ).toBe(400);
  expect(
    (
      await mutate(
        request,
        '/platform/support/tickets/' + ticket.id,
        { status: 'in_progress' },
        crypto.randomUUID(),
        'PATCH',
      )
    ).status(),
  ).toBe(403);
  const other = await playwright.request.newContext({ baseURL: origin });
  await auth(other);
  expect((await other.get('/api/v1/support/tickets/' + ticket.id)).status()).toBe(404);
  expect((await other.get('/api/v1/audit-events/' + ticket.id)).status()).toBe(404);
  const operator = await playwright.request.newContext({ baseURL: origin });
  await auth(operator, 'operator@example.com');
  expect(
    (
      await mutate(
        operator,
        '/platform/support/tickets/' + ticket.id,
        { status: 'resolved' },
        crypto.randomUUID(),
        'PATCH',
      )
    ).status(),
  ).toBe(409);
  const statusKey = crypto.randomUUID();
  expect(
    (
      await mutate(
        operator,
        '/platform/support/tickets/' + ticket.id,
        { status: 'in_progress' },
        statusKey,
        'PATCH',
      )
    ).status(),
  ).toBe(200);
  expect(
    (
      await mutate(
        operator,
        '/platform/support/tickets/' + ticket.id,
        { status: 'in_progress' },
        statusKey,
        'PATCH',
      )
    ).status(),
  ).toBe(200);
  const current = await (await request.get('/api/v1/support/tickets/' + ticket.id)).json();
  expect(current.history.map((item: { status: string }) => item.status)).toEqual([
    'open',
    'in_progress',
  ]);
  expect(current.status).toBe('in_progress');
  const events = await (await request.get('/api/v1/audit-events?entity=' + ticket.id)).json();
  expect(events.items.map((item: { action: string }) => item.action).sort()).toEqual([
    'support.ticket_created',
    'support.ticket_status_changed',
  ]);
  expect(
    events.items.every(
      (item: { account_id: string }) => item.account_id === owner.identity.account_id,
    ),
  ).toBe(true);
  await other.dispose();
  await operator.dispose();
});
test('Аудит: реальные операции, фильтры, курсоры, детали и доступ по ролям', async ({
  request,
  playwright,
}) => {
  const session = await auth(request);
  for (let i = 0; i < 3; i++)
    expect(
      (
        await mutate(request, '/agents', {
          name: 'Проект ' + i,
          website: '',
          description: 'Не публиковать это описание в аудите',
        })
      ).status(),
    ).toBe(201);
  const response = await request.get(
    '/api/v1/audit-events?limit=1&action=agent.created&outcome=success',
  );
  expect(response.status()).toBe(200);
  const first = await response.json();
  expect(first.items).toHaveLength(1);
  const next = await (
    await request.get(
      '/api/v1/audit-events?limit=1&action=agent.created&outcome=success&cursor=' +
        encodeURIComponent(first.next_cursor),
    )
  ).json();
  expect(next.items[0].id).not.toBe(first.items[0].id);
  expect(
    (
      await request.get('/api/v1/audit-events?cursor=' + encodeURIComponent(first.next_cursor))
    ).status(),
  ).toBe(400);
  expect((await request.get('/api/v1/audit-events?outcome=wrong')).status()).toBe(400);
  expect((await request.get('/api/v1/audit-events?actor=unknown')).status()).toBe(400);
  expect((await request.get('/api/v1/audit-events?from=2026-01-01')).status()).toBe(400);
  const event = first.items[0];
  const filtered = await (
    await request.get(
      `/api/v1/audit-events?entity=${event.resource_id}&actor=${session.identity.user_id}`,
    )
  ).json();
  expect(filtered.items).toHaveLength(1);
  const exclusive = await (
    await request.get('/api/v1/audit-events?to=' + encodeURIComponent(event.created_at))
  ).json();
  expect(
    exclusive.items.every((item: { created_at: string }) => item.created_at < event.created_at),
  ).toBe(true);
  const detail = await (await request.get('/api/v1/audit-events/' + event.id)).json();
  expect(detail).toEqual(event);
  expect(Object.keys(detail).sort()).toEqual(
    [
      'id',
      'account_id',
      'actor_id',
      'action',
      'resource_type',
      'resource_id',
      'request_id',
      'created_at',
    ].sort(),
  );
  expect(JSON.stringify(detail)).not.toContain('Не публиковать');
  const other = await playwright.request.newContext({ baseURL: origin });
  await auth(other);
  expect((await other.get('/api/v1/audit-events/' + event.id)).status()).toBe(404);
  for (const [email, status] of [
    ['admin@example.com', 403],
    ['member@example.com', 403],
    ['auditor@example.com', 200],
  ] as const) {
    await auth(other, email);
    expect((await other.get('/api/v1/audit-events')).status()).toBe(status);
  }
  await auth(other, 'member@example.com');
  expect((await mutate(other, '/support/tickets', input)).status()).toBe(201);
  await other.dispose();
});
test('Поддержка в кабинете: потеря ответа, повтор после перезагрузки и обновление истории', async ({
  page,
  context,
  playwright,
}) => {
  await auth(context.request);
  await page.goto('/#/app/support');
  await page.getByRole('button', { name: 'Создать заявку', exact: true }).click();
  await page.getByLabel('Тема заявки').fill('Проблема на сайте');
  await page.getByLabel('Описание проблемы').fill('Не видно кнопку');
  let dropped = false;
  await page.route('**/api/v1/support/tickets', async (route) => {
    if (route.request().method() === 'POST' && !dropped) {
      dropped = true;
      await route.fetch();
      await route.abort('failed');
    } else await route.continue();
  });
  await page.getByRole('button', { name: 'Отправить заявку', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('button', { name: 'Повторить отправку', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const tickets = await (await context.request.get('/api/v1/support/tickets')).json();
  expect(tickets.items).toHaveLength(1);
  await expect(page.locator('.support__details h2')).toHaveText('Проблема на сайте');
  const operator = await playwright.request.newContext({ baseURL: origin });
  await auth(operator, 'operator@example.com');
  await mutate(
    operator,
    '/platform/support/tickets/' + tickets.items[0].id,
    { status: 'in_progress' },
    crypto.randomUUID(),
    'PATCH',
  );
  await page.getByRole('button', { name: 'Обновить статус' }).click();
  await expect(page.locator('.support__details .ticket-status')).toHaveText('В работе');
  await expect(page.locator('.ticket-timeline')).toContainText('Взята в работу');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.support__details')).toBeVisible();
  await page.getByRole('button', { name: 'К заявкам', exact: true }).click();
  await expect(page.locator('.support__list .ticket-status')).toHaveText('В работе');
  await expect(page.locator('.support__list')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: '/tmp/faq-support-mobile.png', fullPage: true });
  await operator.dispose();
});
test('Аудит в кабинете: фильтры на сервере, детали, ошибки и мобильная ширина', async ({
  page,
  context,
}) => {
  await auth(context.request);
  await mutate(context.request, '/agents', {
    name: 'Проект для журнала',
    website: '',
    description: '',
  });
  await page.goto('/#/app/audit');
  await expect(page.getByRole('heading', { name: 'Журнал действий' })).toBeVisible();
  await page.getByRole('combobox', { name: 'Действие', exact: true }).click();
  await page.getByRole('option', { name: 'Проект создан', exact: true }).click();
  const loading = page.waitForRequest(
    (req) => req.url().includes('/audit-events?') && req.url().includes('action=agent.created'),
  );
  await page.getByRole('button', { name: 'Применить', exact: true }).click();
  await loading;
  await expect(page.locator('.audit__table tbody tr')).toHaveCount(1);
  await page.getByRole('button', { name: /Открыть событие/ }).click();
  await expect(page.getByRole('dialog')).toContainText('Код действия');
  await expect(page.getByRole('dialog')).toContainText('agent.created');
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await page.getByRole('button', { name: 'Сбросить', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Действие', exact: true })).toHaveText(
    'Все действия',
  );
  const resetRequest = page.waitForRequest(
    (req) => req.url().includes('/audit-events?') && !req.url().includes('action='),
  );
  await page.getByRole('button', { name: 'Применить', exact: true }).click();
  await resetRequest;
  await page.screenshot({ path: '/tmp/faq-audit-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.route('**/api/v1/audit-events?**', (route) =>
    route.fulfill({
      status: 403,
      contentType: 'application/json',
      body: JSON.stringify({ code: 'forbidden', message: 'Forbidden' }),
    }),
  );
  await page.getByRole('button', { name: 'Обновить', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Недостаточно прав');
  await expect(page.locator('.audit__table')).toHaveCount(0);
});
test('Виджет: выбор иконки и положение справа от подписи в двух предпросмотрах', async ({
  page,
  context,
}) => {
  await auth(context.request);
  const agent = await (
    await mutate(context.request, '/agents', {
      name: 'Кнопка виджета',
      website: '',
      description: '',
    })
  ).json();
  await page.goto(`/#/app/projects/${agent.id}/widget`);
  await page.getByRole('combobox', { name: 'Иконка кнопки' }).click();
  await page.getByRole('option', { name: 'Вопрос', exact: true }).click();
  const inline = page.locator('.widget-settings__preview .widget__launch');
  await expect(inline).toHaveAttribute('data-icon', 'help');
  await page.getByLabel('Подпись на кнопке').fill('Задать вопрос');
  await expect(inline.locator('span')).toHaveText('Задать вопрос');
  const textBox = await inline.locator('span').boundingBox();
  const iconBox = await inline.locator('svg').boundingBox();
  expect(iconBox!.x).toBeGreaterThan(textBox!.x);
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'Открыть внешний виджет' }).click();
  const popup = await popupPromise;
  const launcher = popup.getByRole('button', { name: 'Открыть чат', exact: true });
  await expect(launcher).toHaveAttribute('data-icon', 'help');
  const externalText = await launcher.locator('span').boundingBox();
  const externalIcon = await launcher.locator('svg').boundingBox();
  expect(externalIcon!.x).toBeGreaterThan(externalText!.x);
  await page.getByRole('combobox', { name: 'Иконка кнопки' }).click();
  await page.getByRole('option', { name: 'Чат', exact: true }).click();
  await expect(launcher).toHaveAttribute('data-icon', 'chat');
  await page.getByLabel('Подпись на кнопке').fill('Связаться с нами');
  await expect(launcher.locator('span')).toHaveText('Связаться с нами');
  await popup.reload();
  await expect(launcher).toHaveAttribute('data-icon', 'chat');
  await popup.close();
});
