import { expect, test } from '@playwright/test';
import type { APIRequestContext } from '@playwright/test';
const origin = 'http://127.0.0.1:5177';
test.use({ baseURL: origin });
async function auth(client: APIRequestContext, email?: string) {
  const { csrf_token } = await (await client.get('/api/v1/auth/csrf')).json();
  const response = await client.post(`/api/v1/auth/${email ? 'login' : 'register'}`, {
    headers: { Origin: origin, 'X-CSRF-Token': csrf_token },
    data: { email: email ?? `widget-${crypto.randomUUID()}@example.com`, password: 'demopassword' },
  });
  expect(response.ok()).toBe(true);
  return response.json();
}
async function mutation(
  client: APIRequestContext,
  path: string,
  method: string,
  data?: unknown,
  etag?: string,
  key = crypto.randomUUID(),
) {
  const { csrf_token } = await (await client.get('/api/v1/auth/csrf')).json();
  return client.fetch(`/api/v1${path}`, {
    method,
    headers: {
      Origin: origin,
      'X-CSRF-Token': csrf_token,
      'Idempotency-Key': key,
      ...(etag ? { 'If-Match': etag } : {}),
    },
    ...(data === undefined ? {} : { data }),
  });
}
async function agent(client: APIRequestContext) {
  const response = await mutation(client, '/agents', 'POST', {
    name: 'Настройки проекта',
    website: '',
    description: '',
  });
  expect(response.status()).toBe(201);
  return response.json();
}
test('HTTP: полный draft, ETag, CAS, no-op, общее пространство ключей reset/PATCH и аудит', async ({
  request,
}) => {
  await auth(request);
  const project = await agent(request);
  const path = `/agents/${project.id}/widget-settings`;
  const get = await request.get('/api/v1' + path);
  const initial = await get.json();
  expect(get.headers().etag).toBe('"1"');
  const draft = {
    ...initial.draft,
    name: 'Наш помощник',
    font_family: 'Verdana',
    font_size: 24,
    offset_x: 0,
    offset_y: 64,
    radius: 32,
    button_shape: 'rounded',
    icon_id: 'message',
    avatar_asset_id: 'asset_preserved',
    button_label: 'Связаться с нами',
  };
  const key = crypto.randomUUID();
  const update = await mutation(request, path, 'PATCH', draft, '"1"', key);
  expect(update.status()).toBe(200);
  expect(update.headers().etag).toBe('"2"');
  const current = await update.json();
  expect(current).toEqual({ config_revision: 2, published_config_revision: 0, draft });
  expect((await mutation(request, path, 'PATCH', draft, '"1"')).status()).toBe(412);
  expect(
    (await mutation(request, path, 'PATCH', { ...draft, name: 'Иной текст' }, '"1"', key)).status(),
  ).toBe(409);
  expect((await mutation(request, path + '/reset', 'POST', undefined, '"1"', key)).status()).toBe(
    409,
  );
  const unchanged = await mutation(request, path, 'PATCH', draft, '"2"');
  expect((await unchanged.json()).config_revision).toBe(2);
  const resetKey = crypto.randomUUID();
  const reset = await mutation(request, path + '/reset', 'POST', undefined, '"2"', resetKey);
  expect(reset.status()).toBe(200);
  expect((await reset.json()).draft).toEqual(initial.draft);
  const replay = await mutation(request, path, 'PATCH', draft, '"1"', key);
  expect(await replay.json()).toEqual(current);
  expect(replay.headers().etag).toBe('"2"');
  const newest = await (await request.get('/api/v1' + path)).json();
  expect(newest.config_revision).toBe(3);
  expect(newest.published_config_revision).toBe(0);
  const events = await (
    await request.get(`/api/v1/audit-events?action=widget.settings_updated&entity=${project.id}`)
  ).json();
  expect(events.items).toHaveLength(3);
  expect((await (await request.get('/api/v1/agents/' + project.id)).json()).status).toBe('draft');
});
test('HTTP: scope, роли, CSRF, обязательные поля, лимиты и пустое тело reset', async ({
  request,
  playwright,
}) => {
  await auth(request);
  const project = await agent(request);
  const path = `/agents/${project.id}/widget-settings`;
  const { draft } = await (await request.get('/api/v1' + path)).json();
  expect((await mutation(request, path, 'PATCH', draft)).status()).toBe(400);
  for (const payload of [
    { ...draft, font_family: 'Manrope' },
    { ...draft, offset_y: 65 },
    { ...draft, font_size: 11 },
    { ...draft, button_label: '' },
    { draft },
    { ...draft, unknown: true },
    { ...draft, avatar_asset_id: 'data:image/png;base64,abc' },
  ])
    expect((await mutation(request, path, 'PATCH', payload, '"1"')).status()).toBe(400);
  expect((await mutation(request, path + '/reset', 'POST', {}, '"1"')).status()).toBe(400);
  expect(
    (
      await request.patch('/api/v1' + path, {
        headers: { Origin: origin, 'If-Match': '"1"', 'Idempotency-Key': crypto.randomUUID() },
        data: draft,
      })
    ).status(),
  ).toBe(403);
  const other = await playwright.request.newContext({ baseURL: origin });
  await auth(other);
  expect((await other.get('/api/v1' + path)).status()).toBe(404);
  await auth(other, 'member@example.com');
  expect((await other.get('/api/v1' + path)).status()).toBe(403);
  await other.dispose();
});
test('UI: серверный draft, полное сохранение и reset без публикации', async ({ page, context }) => {
  await auth(context.request);
  const project = await agent(context.request);
  const path = `/agents/${project.id}/widget-settings`;
  const initial = await (await context.request.get('/api/v1' + path)).json();
  const draft = {
    ...initial.draft,
    avatar_asset_id: 'asset_existing',
    font_family: 'Verdana',
    font_size: 23,
    offset_x: 0,
    offset_y: 64,
    icon_id: 'message',
    button_shape: 'rounded',
    button_label: 'Связаться',
  };
  await mutation(context.request, path, 'PATCH', draft, '"1"');
  await page.goto(`/#/app/projects/${project.id}/widget`);
  await expect(page.getByLabel('Название бота')).toHaveValue('Помощник');
  await expect(page.getByLabel('Отступ по вертикали, px')).toHaveValue('64');
  await expect(page.getByRole('combobox', { name: 'Шрифт', exact: true })).toHaveText('Verdana');
  await expect(page.getByLabel('Размер шрифта, px')).toHaveValue('23');
  await expect(page.getByRole('button', { name: 'Заменить аватар' })).toHaveCount(0);
  await expect(page.getByLabel('Показать подпись на кнопке')).toHaveCount(0);
  await page.getByLabel('Название бота').fill('Помощник магазина');
  const requestPromise = page.waitForRequest(
    (req) => req.url().endsWith(path) && req.method() === 'PATCH',
  );
  await page.getByRole('button', { name: 'Сохранить настройки', exact: true }).click();
  const sent = await requestPromise;
  expect(sent.headers()['if-match']).toBe('"2"');
  expect(sent.headers()['idempotency-key']).toBeTruthy();
  expect(sent.headers()['x-csrf-token']).toBeTruthy();
  expect(sent.postDataJSON()).toEqual({ ...draft, name: 'Помощник магазина' });
  await expect(
    page.getByRole('button', { name: 'Сохранить настройки', exact: true }),
  ).toBeEnabled();
  await page.reload();
  await expect(page.getByLabel('Название бота')).toHaveValue('Помощник магазина');
  await page.getByRole('button', { name: 'Сбросить настройки', exact: true }).click();
  await page.getByRole('button', { name: 'Отмена', exact: true }).click();
  await expect(page.getByLabel('Название бота')).toHaveValue('Помощник магазина');
  await page.getByRole('button', { name: 'Сбросить настройки', exact: true }).click();
  const resetPromise = page.waitForRequest((req) => req.url().endsWith(path + '/reset'));
  await page.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  const reset = await resetPromise;
  expect(reset.method()).toBe('POST');
  expect(reset.postData()).toBeNull();
  await expect(page.getByLabel('Название бота')).toHaveValue('Помощник');
  expect((await (await context.request.get('/api/v1/agents/' + project.id)).json()).status).toBe(
    'draft',
  );
  await page.screenshot({ path: '/tmp/faq-widget-api-desktop.png', fullPage: true });
});
test('UI: потерянный ответ PATCH повторяется после reload с прежними ключом, версией и телом', async ({
  page,
  context,
}) => {
  await auth(context.request);
  const project = await agent(context.request);
  const path = `/agents/${project.id}/widget-settings`;
  await page.goto(`/#/app/projects/${project.id}/widget`);
  await page.getByLabel('Название бота').fill('Сохранить один раз');
  let dropped = false;
  const mutations: { key: string; etag: string; body: unknown }[] = [];
  await page.route('**/widget-settings', async (route) => {
    const req = route.request();
    if (req.method() !== 'PATCH') return route.continue();
    mutations.push({
      key: req.headers()['idempotency-key'],
      etag: req.headers()['if-match'],
      body: req.postDataJSON(),
    });
    if (!dropped) {
      dropped = true;
      await route.fetch();
      await route.abort('failed');
    } else await route.continue();
  });
  await page.getByRole('button', { name: 'Сохранить настройки', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Название бота')).toHaveValue('Сохранить один раз');
  await expect(page.getByLabel('Название бота')).toBeDisabled();
  // Another editor has saved a newer draft before the retry of our lost response.
  const current = await (await context.request.get('/api/v1' + path)).json();
  await mutation(
    context.request,
    path,
    'PATCH',
    { ...current.draft, name: 'Более новая версия' },
    `"${current.config_revision}"`,
  );
  await page.getByRole('button', { name: 'Повторить сохранение', exact: true }).click();
  await expect(page.getByLabel('Название бота')).toHaveValue('Более новая версия');
  expect(mutations).toHaveLength(2);
  expect(mutations[1]).toEqual(mutations[0]);
  const events = await (
    await context.request.get(
      `/api/v1/audit-events?action=widget.settings_updated&entity=${project.id}`,
    )
  ).json();
  expect(events.items).toHaveLength(2);
});
test('UI: 412 оставляет правки, свежая версия загружается по подтверждению', async ({
  page,
  context,
}) => {
  await auth(context.request);
  const project = await agent(context.request);
  const path = `/agents/${project.id}/widget-settings`;
  await page.goto(`/#/app/projects/${project.id}/widget`);
  await page.getByLabel('Название бота').fill('Мои правки');
  const { draft } = await (await context.request.get('/api/v1' + path)).json();
  await mutation(context.request, path, 'PATCH', { ...draft, name: 'Чужие правки' }, '"1"');
  await page.getByRole('button', { name: 'Сохранить настройки', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('изменены в другом окне');
  await expect(page.getByLabel('Название бота')).toHaveValue('Мои правки');
  await page.getByRole('button', { name: 'Загрузить актуальные настройки' }).click();
  await page.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await expect(page.getByLabel('Название бота')).toHaveValue('Чужие правки');
  await page.getByLabel('Название бота').fill('Новая согласованная версия');
  await page.getByRole('button', { name: 'Сохранить настройки', exact: true }).click();
  await expect(page.getByLabel('Название бота')).toBeEnabled();
  expect((await (await context.request.get('/api/v1' + path)).json()).draft.name).toBe(
    'Новая согласованная версия',
  );
});
test('UI: ошибки чтения/сброса, точный повтор reset, мобильный preview', async ({
  page,
  context,
}) => {
  await auth(context.request);
  const project = await agent(context.request);
  const path = `/agents/${project.id}/widget-settings`;
  await page.route('**/widget-settings', (route) =>
    route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ code: 'not_found', message: 'Нет данных' }),
    }),
  );
  await page.goto(`/#/app/projects/${project.id}/widget`);
  await expect(page.getByRole('alert')).toContainText('не найдены');
  await expect(page.getByLabel('Название бота')).toHaveCount(0);
  await page.unroute('**/widget-settings');
  await page.getByRole('button', { name: 'Повторить загрузку' }).click();
  await expect(page.getByLabel('Название бота')).toBeVisible();
  await page.getByLabel('Название бота').fill('Проверка сброса');
  await page.getByRole('button', { name: 'Сохранить настройки', exact: true }).click();
  await expect(page.getByLabel('Название бота')).toBeEnabled();
  let lost = false;
  const keys: string[] = [];
  await page.route('**/widget-settings/reset', async (route) => {
    keys.push(route.request().headers()['idempotency-key']);
    if (!lost) {
      lost = true;
      await route.fetch();
      await route.abort('failed');
    } else await route.continue();
  });
  await page.getByRole('button', { name: 'Сбросить настройки', exact: true }).click();
  await page.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Повторить сброс', exact: true }).click();
  await expect(page.getByLabel('Название бота')).toHaveValue('Помощник');
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByLabel('Подпись на кнопке').fill('Очень длинная подпись для кнопки виджета');
  await page.getByLabel('Размер шрифта, px').fill('24');
  await page.getByLabel('Отступ по горизонтали, px').fill('64');
  await page.getByLabel('Отступ по вертикали, px').fill('64');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'Открыть внешний виджет' }).click();
  const popup = await popupPromise;
  await popup.setViewportSize({ width: 360, height: 800 });
  const launcher = popup.getByRole('button', { name: 'Открыть чат', exact: true });
  await expect(launcher).toBeVisible();
  expect(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await launcher.click();
  const windowBox = await popup.locator('.widget-demo__window').boundingBox();
  expect(windowBox!.x).toBeGreaterThanOrEqual(0);
  expect(windowBox!.x + windowBox!.width).toBeLessThanOrEqual(360);
  await popup.close();
  await page.screenshot({ path: '/tmp/faq-widget-api-mobile.png', fullPage: true });
});

test('UI: некорректный серверный DTO и отсутствующий ETag не подменяются локальными настройками', async ({
  page,
  context,
}) => {
  await auth(context.request);
  const project = await agent(context.request);
  const path = `/agents/${project.id}/widget-settings`;
  const settings = await (await context.request.get('/api/v1' + path)).json();
  await page.route('**/widget-settings', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(settings) }),
  );
  await page.goto(`/#/app/projects/${project.id}/widget`);
  await expect(page.getByRole('alert')).toContainText('некорректные настройки');
  await expect(page.getByLabel('Название бота')).toHaveCount(0);
  await page.unroute('**/widget-settings');
  await page.route('**/widget-settings', (route) =>
    route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'application/json', ETag: '"1"' },
      body: JSON.stringify({ ...settings, draft: { ...settings.draft, font_family: 'unknown' } }),
    }),
  );
  await page.getByRole('button', { name: 'Повторить загрузку' }).click();
  await expect(page.getByRole('alert')).toContainText('некорректные настройки');
});
