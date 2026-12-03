import { expect, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
const origin = 'http://127.0.0.1:5178';
async function csrf(client: APIRequestContext) {
  const session = await client.get('/api/v1/auth/session');
  if (session.status() === 200) return (await session.json()).csrf_token as string;
  expect(session.status()).toBe(401);
  return (await (await client.get('/api/v1/auth/csrf')).json()).csrf_token as string;
}
async function authenticate(client: APIRequestContext, email?: string) {
  const csrf_token = await csrf(client);
  const response = await client.post(`/api/v1/auth/${email ? 'login' : 'register'}`, {
    headers: { Origin: origin, 'X-CSRF-Token': csrf_token },
    data: { email: email ?? `go-${crypto.randomUUID()}@example.com`, password: 'demopassword' },
  });
  expect(response.status()).toBe(email ? 200 : 201);
  return response.json();
}
async function mutation(
  client: APIRequestContext,
  path: string,
  method: string,
  data?: unknown,
  options: { key?: string; etag?: string } = {},
) {
  const csrf_token = await csrf(client);
  return client.fetch('/api/v1' + path, {
    method,
    headers: {
      Origin: origin,
      'X-CSRF-Token': csrf_token,
      'Idempotency-Key': options.key ?? crypto.randomUUID(),
      ...(options.etag ? { 'If-Match': options.etag } : {}),
    },
    ...(data === undefined ? {} : { data }),
  });
}
async function agent(client: APIRequestContext, name = 'Проект на Go') {
  const response = await mutation(client, '/agents', 'POST', {
    name,
    website: '',
    description: '',
  });
  expect(response.status()).toBe(201);
  return response.json();
}
async function loginUi(page: Page, email: string) {
  await page.goto('/#/login');
  await page.getByLabel('Электронная почта').fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill('demopassword');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page).toHaveURL(/#\/app$/);
}
test('Настоящий Go: регистрация, PostgreSQL trial, cookie/CSRF, восстановление сессии и выход', async ({
  page,
  context,
}) => {
  const email = `register-${crypto.randomUUID()}@example.com`;
  await page.goto('/#/register');
  await page.getByLabel('Имя и фамилия', { exact: true }).fill('Тест Go');
  await page.getByLabel('Электронная почта').fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill('demopassword');
  await page.getByLabel('Повторите пароль').fill('demopassword');
  await page.getByLabel('Я принимаю условия использования').check();
  await page.getByRole('button', { name: 'Создать аккаунт', exact: true }).click();
  await expect(page).toHaveURL(/#\/app$/);
  const session = await (await context.request.get('/api/v1/auth/session')).json();
  expect(session.identity.role).toBe('owner');
  const balance = await (await context.request.get('/api/v1/packages/balance')).json();
  expect(balance.remaining_requests).toBe(25);
  expect(balance.allocations.active_count).toBe(1);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Мои проекты' })).toBeVisible();
  const cookies = await context.cookies();
  expect(cookies.find((c) => c.name === 'faqbot_session')).toMatchObject({
    httpOnly: true,
    sameSite: 'Lax',
    secure: false,
  });
  expect(
    (
      await context.request.post('/api/v1/agents', {
        headers: { Origin: origin, 'Idempotency-Key': crypto.randomUUID() },
        data: { name: 'Без CSRF', website: '', description: '' },
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await context.request.post('/api/v1/agents', {
        headers: {
          Origin: 'https://other.invalid',
          'X-CSRF-Token': session.csrf_token,
          'Idempotency-Key': crypto.randomUUID(),
        },
        data: { name: 'Чужой Origin', website: '', description: '' },
      })
    ).status(),
  ).toBe(403);
  await page.locator('.sidebar__profile').click();
  await page.getByRole('button', { name: 'Выйти', exact: true }).click();
  await expect(page).toHaveURL(/#\/login/);
  expect((await context.request.get('/api/v1/auth/session')).status()).toBe(401);
  await loginUi(page, email);
  expect(
    (await (await context.request.get('/api/v1/packages/balance')).json()).allocations.active_count,
  ).toBe(1);
});
test('Настоящий Go: проекты, scope компании, lost response, ETag/412 и tombstone', async ({
  page,
  context,
  playwright,
}) => {
  await authenticate(context.request);
  await page.goto('/#/app');
  await page
    .locator('.topbar')
    .getByRole('button', { name: 'Создать проект', exact: true })
    .click();
  await page.getByLabel('Название проекта').fill('Создан через Go');
  let dropped = false;
  const keys: string[] = [];
  await page.route('**/api/v1/agents', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    keys.push(route.request().headers()['idempotency-key']);
    if (!dropped) {
      dropped = true;
      await route.fetch();
      await route.abort('failed');
    } else await route.continue();
  });
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Создать проект', exact: true })
    .click();
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Создать проект', exact: true })
    .click();
  await expect(page).toHaveURL(/#\/app\/projects\/[^/]+\/sources$/);
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  await expect(
    page.locator('.project-identity').getByRole('heading', { name: 'Создан через Go' }),
  ).toBeVisible();
  const all = await (await context.request.get('/api/v1/agents')).json();
  expect(all.items).toHaveLength(1);
  const project = all.items[0];
  await page.reload();
  await expect(
    page.locator('.project-identity').getByRole('heading', { name: 'Создан через Go' }),
  ).toBeVisible();
  const key = crypto.randomUUID();
  const payload = { name: 'Редакция', website: 'example.org', description: 'Описание' };
  expect(
    (
      await mutation(context.request, '/agents/' + project.id, 'PATCH', payload, {
        key,
        etag: '"1"',
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await mutation(context.request, '/agents/' + project.id, 'PATCH', payload, {
        key,
        etag: '"1"',
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await mutation(
        context.request,
        '/agents/' + project.id,
        'PATCH',
        { ...payload, name: 'Старая версия' },
        { etag: '"1"' },
      )
    ).status(),
  ).toBe(412);
  const other = await playwright.request.newContext({ baseURL: origin });
  await authenticate(other);
  expect((await other.get('/api/v1/agents/' + project.id)).status()).toBe(404);
  const deletion = await mutation(context.request, '/agents/' + project.id, 'DELETE');
  expect(deletion.status()).toBe(202);
  expect((await context.request.get('/api/v1/agents/' + project.id)).status()).toBe(404);
  await other.dispose();
});
test('Настоящий Go: настройки виджета через UI, сброс и конфликт config_revision', async ({
  page,
  context,
}) => {
  await authenticate(context.request);
  const project = await agent(context.request);
  await page.goto(`/#/app/projects/${project.id}/widget`);
  await page.getByLabel('Название бота').fill('Виджет на Go');
  await page.getByRole('combobox', { name: 'Иконка кнопки' }).click();
  await page.getByRole('option', { name: 'Вопрос', exact: true }).click();
  await page.getByRole('button', { name: 'Сохранить настройки', exact: true }).click();
  await expect(page.getByLabel('Название бота')).toBeEnabled();
  await page.reload();
  await expect(page.getByLabel('Название бота')).toHaveValue('Виджет на Go');
  const path = `/agents/${project.id}/widget-settings`;
  const response = await context.request.get('/api/v1' + path);
  const current = await response.json();
  expect(response.headers().etag).toBe(`"${current.config_revision}"`);
  expect(
    (
      await mutation(
        context.request,
        path,
        'PATCH',
        { ...current.draft, name: 'Из другого окна' },
        { etag: response.headers().etag },
      )
    ).status(),
  ).toBe(200);
  await page.getByLabel('Название бота').fill('Мои правки');
  await page.getByRole('button', { name: 'Сохранить настройки', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('изменены в другом окне');
  await expect(page.getByLabel('Название бота')).toHaveValue('Мои правки');
  await page.getByRole('button', { name: 'Загрузить актуальные настройки' }).click();
  await page.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await expect(page.getByLabel('Название бота')).toHaveValue('Из другого окна');
  await page.getByRole('button', { name: 'Сбросить настройки', exact: true }).click();
  await page.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await expect(page.getByLabel('Название бота')).toHaveValue('Помощник');
  const saved = await (await context.request.get('/api/v1' + path)).json();
  expect(saved.published_config_revision).toBe(0);
  expect((await (await context.request.get('/api/v1/agents/' + project.id)).json()).status).toBe(
    'draft',
  );
});
test('Настоящий Go: тестовый вопрос принят, история сохраняется без выдуманного AI-ответа', async ({
  page,
  context,
}) => {
  await authenticate(context.request);
  const project = await agent(context.request);
  await page.goto(`/#/app/projects/${project.id}/test`);
  await page.getByRole('button', { name: 'Новый диалог', exact: true }).click();
  await page.getByRole('textbox', { name: 'Тестовый вопрос' }).fill('Вопрос для настоящего Go');
  await page.getByRole('button', { name: 'Отправить', exact: true }).click();
  await expect(page.getByText('Вопрос для настоящего Go', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Вопрос для настоящего Go', { exact: true })).toBeVisible();
  const dialogs = await (
    await context.request.get(`/api/v1/agents/${project.id}/conversations`)
  ).json();
  const messages = await (
    await context.request.get(`/api/v1/conversations/${dialogs.items[0].id}/messages`)
  ).json();
  expect(messages.items).toHaveLength(1);
  expect(messages.items[0]).toMatchObject({
    question: 'Вопрос для настоящего Go',
    status: 'accepted',
    answer: null,
  });
});
test('Настоящий Go: поддержка, права оператора и история в кабинете', async ({
  page,
  context,
  browser,
}) => {
  await authenticate(context.request);
  await page.goto('/#/app/support');
  await page.getByRole('button', { name: 'Создать заявку', exact: true }).click();
  await page.getByLabel('Тема заявки').fill('Проблема на Go');
  await page.getByLabel('Описание проблемы').fill('Проверка настоящего обработчика');
  await page.getByRole('button', { name: 'Отправить заявку', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.support__details h2')).toHaveText('Проблема на Go');
  const tickets = await (await context.request.get('/api/v1/support/tickets')).json();
  const id = tickets.items[0].id;
  expect(
    (
      await mutation(context.request, '/platform/support/tickets/' + id, 'PATCH', {
        status: 'in_progress',
      })
    ).status(),
  ).toBe(403);
  const operator = await browser.newContext({ baseURL: origin });
  await authenticate(operator.request, 'operator@example.com');
  const operatorPage = await operator.newPage();
  await operatorPage.goto('/#/app/platform/support');
  await operatorPage.getByLabel('ID заявки поддержки').fill(id);
  await operatorPage.getByRole('button', { name: 'Изменить статус', exact: true }).click();
  await expect(operatorPage.getByRole('heading', { name: 'Результат операции' })).toBeVisible();
  await page.getByRole('button', { name: 'Обновить статус', exact: true }).click();
  await expect(page.locator('.support__details .ticket-status')).toHaveText('В работе');
  await expect(page.locator('.ticket-timeline')).toContainText('Взята в работу');
  await operator.close();
});
test('Настоящий Go: аудит реальных операций, фильтры, детали и RBAC', async ({
  page,
  context,
  playwright,
}) => {
  await authenticate(context.request);
  const project = await agent(context.request, 'Проект для аудита Go');
  await page.goto('/#/app/audit');
  await page.getByRole('combobox', { name: 'Действие', exact: true }).click();
  await page.getByRole('option', { name: 'Проект создан', exact: true }).click();
  await page.getByRole('button', { name: 'Применить', exact: true }).click();
  await expect(page.locator('.audit__table tbody tr')).toHaveCount(1);
  await page.getByRole('button', { name: /Открыть событие/ }).click();
  await expect(page.getByRole('dialog')).toContainText(project.id);
  const admin = await playwright.request.newContext({ baseURL: origin });
  await authenticate(admin, 'admin@example.com');
  expect((await admin.get('/api/v1/audit-events')).status()).toBe(403);
  await authenticate(admin, 'auditor@example.com');
  expect((await admin.get('/api/v1/audit-events')).status()).toBe(200);
  await admin.dispose();
});
test('Настоящий Go: каталог, trial, заявки и однократное начисление пакета', async ({
  page,
  context,
  playwright,
}) => {
  await authenticate(context.request);
  await page.goto('/#/app/tokens');
  await expect(page.getByRole('heading', { name: 'Обращения', exact: true })).toBeVisible();
  const catalog = await (await context.request.get('/api/v1/packages')).json();
  expect(catalog.items.length).toBeGreaterThan(0);
  const pack = catalog.items[0];
  const before = await (await context.request.get('/api/v1/packages/balance')).json();
  expect(before.remaining_requests).toBe(25);
  await page.getByRole('button', { name: 'Подать заявку', exact: true }).first().click();
  await expect(page.locator('.tokens li').filter({ hasText: 'На рассмотрении' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Отменить заявку', exact: true }).click();
  await expect(page.locator('.tokens li').filter({ hasText: 'Отменена' })).toHaveCount(1);
  const key = crypto.randomUUID();
  const creation = await mutation(
    context.request,
    '/package-requests',
    'POST',
    { package_id: pack.id },
    { key },
  );
  expect(creation.status()).toBe(201);
  const request = await creation.json();
  expect(
    (
      await mutation(context.request, '/package-requests', 'POST', { package_id: pack.id }, { key })
    ).status(),
  ).toBe(201);
  expect(
    (
      await mutation(context.request, '/platform/package-requests/' + request.id, 'PATCH', {
        status: 'approved',
        basis: { kind: 'external_order', order_id: 'go-test-' + request.id },
      })
    ).status(),
  ).toBe(403);
  const operator = await playwright.request.newContext({ baseURL: origin });
  await authenticate(operator, 'operator@example.com');
  const decision = {
    status: 'approved',
    basis: { kind: 'external_order', order_id: 'go-test-' + request.id },
  };
  const decisionKey = crypto.randomUUID();
  expect(
    (
      await mutation(operator, '/platform/package-requests/' + request.id, 'PATCH', decision, {
        key: decisionKey,
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await (
        await mutation(operator, '/platform/package-requests/' + request.id, 'PATCH', decision, {
          key: decisionKey,
        })
      ).json()
    ).replayed,
  ).toBe(true);
  const after = await (await context.request.get('/api/v1/packages/balance')).json();
  expect(after.remaining_requests).toBe(25 + pack.requests);
  await page.reload();
  await expect(page.locator('.tokens li').filter({ hasText: 'Одобрена' })).toHaveCount(1);
  await operator.dispose();
});

test('Настоящий Go: 25 сохранений из UI не расходуют лимит bootstrap CSRF', async ({
  page,
  context,
}) => {
  await authenticate(context.request, 'demo@example.com');
  const project = await agent(context.request, 'Регрессия CSRF');
  await page.goto(`/#/app/projects/${project.id}/widget`);
  await expect(page.getByLabel('Название бота')).toBeVisible();
  let bootstrap = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/api/v1/auth/csrf')) bootstrap++;
  });
  for (let i = 1; i <= 25; i++) {
    await page.getByLabel('Название бота').fill('Изменение ' + i);
    await page.getByRole('button', { name: 'Сохранить настройки', exact: true }).click();
    await expect(
      page.getByRole('button', { name: 'Сохранить настройки', exact: true }),
    ).toBeEnabled();
    await expect(page.getByRole('alert')).toHaveCount(0);
  }
  expect(bootstrap).toBe(0);
  const saved = await (
    await context.request.get(`/api/v1/agents/${project.id}/widget-settings`)
  ).json();
  expect(saved.config_revision).toBe(26);
  expect(saved.draft.name).toBe('Изменение 25');
});
