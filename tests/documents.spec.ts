import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { seed } from '../src/data';

test.use({ baseURL: 'http://127.0.0.1:5176' });
const agent = '00000000-0000-4000-8000-000000000311';
const account = '00000000-0000-4000-8000-000000000312';
const document = {
  id: '00000000-0000-4000-8000-000000000313',
  agent_id: agent,
  name: 'Доставка',
  version: 1,
  knowledge_revision: 1,
  status: 'pending',
  error_code: null,
};
async function setup(page: Page) {
  await page.addInitScript(
    ({ db, account, agent }) => {
      if (!localStorage.getItem('faq-workspace-' + account))
        localStorage.setItem(
          'faq-workspace-' + account,
          JSON.stringify({ ...db, projects: [{ ...db.projects[0], id: agent }] }),
        );
    },
    { db: seed, account, agent },
  );
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: {
        identity: {
          user_id: '00000000-0000-4000-8000-000000000310',
          account_id: account,
          role: 'owner',
          audit_read: false,
        },
        expires_at: new Date(Date.now() + 3600000).toISOString(),
        csrf_token: 'document-test-csrf',
      },
    }),
  );
  await page.route('**/api/v1/packages/balance', (route) =>
    route.fulfill({ json: { remaining_requests: 25, allocations: { active_count: 1 } } }),
  );
}
test('Материалы: 503, reload и точный повтор текста; готовность только от сервера', async ({
  page,
}) => {
  await setup(page);
  const calls: { key: string; data: unknown }[] = [];
  let state = 'pending';
  await page.route(`**/api/v1/agents/${agent}/**`, async (route) => {
    if (route.request().method() === 'GET')
      return route.fulfill({
        json: {
          items: calls.length > 1 ? [{ ...document, status: state }] : [],
          next_cursor: null,
        },
      });
    expect(route.request().headers()['x-csrf-token']).toBe('document-test-csrf');
    calls.push({
      key: route.request().headers()['idempotency-key'],
      data: route.request().postDataJSON(),
    });
    if (calls.length === 1)
      return route.fulfill({
        status: 503,
        json: { code: 'storage_unavailable', message: 'Unavailable' },
      });
    await route.fulfill({ status: 202, json: document });
  });
  await page.goto(`/#/app/projects/${agent}/sources`);
  await page.getByRole('button', { name: /Добавить текст/ }).click();
  await page.getByLabel('Название материала').fill('Доставка');
  await page.getByLabel('Содержание').fill('Доставка за три дня.');
  await page.getByRole('button', { name: 'Добавить материал', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('временно недоступна');
  await page.reload();
  await expect(page.getByLabel('Содержание')).toHaveValue('Доставка за три дня.');
  await expect(page.getByLabel('Содержание')).toBeDisabled();
  await page.getByRole('button', { name: 'Повторить отправку', exact: true }).click();
  await expect(page).toHaveURL(/\/processing$/);
  expect(calls[0]).toEqual(calls[1]);
  await expect(page.getByText('Ожидает обработки', { exact: true })).toBeVisible();
  await expect(page.getByText('Материалы обработаны', { exact: true })).toHaveCount(0);
  state = 'ready';
  await expect(page.getByText('Материалы обработаны', { exact: true })).toBeVisible({
    timeout: 10000,
  });
});

test('Материалы: multipart, потеря ответа, повтор исходного файла после reload', async ({
  page,
}) => {
  await setup(page);
  const keys: string[] = [];
  const file = { name: 'доставка.md', mimeType: '', buffer: Buffer.from('Доставка за три дня.') };
  await page.route(`**/api/v1/agents/${agent}/**`, async (route) => {
    if (route.request().method() === 'GET')
      return route.fulfill({ json: { items: [], next_cursor: null } });
    expect(route.request().url()).toContain('/documents/upload');
    expect(route.request().headers()['content-type']).toMatch(/^multipart\/form-data; boundary=/);
    const body = route.request().postDataBuffer()!.toString();
    expect(body).toContain('name="file"; filename=');
    expect(body).toContain('Content-Type: text/plain');
    expect(body).toContain('Доставка за три дня.');
    keys.push(route.request().headers()['idempotency-key']);
    if (keys.length === 1) return route.abort('failed');
    return route.fulfill({ status: 202, json: { ...document, name: file.name } });
  });
  await page.goto(`/#/app/projects/${agent}/sources`);
  await page.getByRole('button', { name: /Загрузить файл/ }).click();
  await page.getByLabel('Файл материала').setInputFiles(file);
  await page.getByRole('button', { name: 'Добавить материал', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Не удалось связаться');
  await page.reload();
  await expect(page.getByText(/Для повтора выберите исходный файл/)).toBeVisible();
  await page
    .getByLabel('Файл материала')
    .setInputFiles({ ...file, buffer: Buffer.from('Другие данные') });
  await page.getByRole('button', { name: 'Повторить отправку', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('тот же файл');
  expect(keys).toHaveLength(1);
  await page.getByLabel('Файл материала').setInputFiles(file);
  await page.getByRole('button', { name: 'Повторить отправку', exact: true }).click();
  await expect(page).toHaveURL(/\/processing$/);
  expect(keys).toEqual([keys[0], keys[0]]);
});

test('Материалы: ограничения файлов, недоступный список и проверка принадлежности', async ({
  page,
}) => {
  await setup(page);
  let fail = false;
  await page.route(`**/api/v1/agents/${agent}/**`, (route) =>
    route.fulfill(
      fail
        ? { status: 500, json: { code: 'internal_error', message: 'Список недоступен' } }
        : { json: { items: [], next_cursor: null } },
    ),
  );
  await page.goto(`/#/app/projects/${agent}/sources`);
  await page.getByRole('button', { name: /Загрузить файл/ }).click();
  await page
    .getByLabel('Файл материала')
    .setInputFiles({ name: 'запись.mp4', mimeType: 'video/mp4', buffer: Buffer.from('media') });
  await expect(page.getByRole('alert')).toContainText('Выберите PDF');
  await page.getByLabel('Файл материала').setInputFiles({
    name: 'большой.txt',
    mimeType: 'text/plain',
    buffer: Buffer.alloc(10 * 1024 * 1024 + 1, 65),
  });
  await expect(page.getByRole('alert')).toContainText('10 МиБ');
  await page.getByRole('button', { name: 'Закрыть', exact: true }).last().click();
  fail = true;
  await page.getByRole('button', { name: 'Обновить', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('Список недоступен');
  await expect(page.getByRole('cell', { name: 'Обработан', exact: true })).toHaveCount(0);
  await page.route(`**/api/v1/agents/${agent}/**`, (route) =>
    route.fulfill({
      json: {
        items: [{ ...document, agent_id: crypto.randomUUID(), name: 'Чужой материал' }],
        next_cursor: null,
      },
    }),
  );
  await page.getByRole('button', { name: 'Повторить загрузку' }).click();
  await expect(page.getByRole('alert')).toContainText('Не удалось прочитать материал');
  await expect(page.getByText('Чужой материал', { exact: true })).toHaveCount(0);
});

test('Материалы: failed → reindex → job, без выдуманного прогресса; мобильный экран', async ({
  page,
}) => {
  await setup(page);
  await page.setViewportSize({ width: 390, height: 844 });
  let accepted = false;
  const jobId = '00000000-0000-4000-8000-000000000314';
  await page.route(`**/api/v1/agents/${agent}/**`, (route) =>
    route.fulfill({
      json: {
        items: [{ ...document, status: accepted ? 'processing' : 'failed' }],
        next_cursor: null,
      },
    }),
  );
  await page.route(`**/api/v1/documents/${document.id}/reindex`, (route) => {
    expect(route.request().postData()).toBe(null);
    expect(route.request().headers()['idempotency-key']).toBeTruthy();
    accepted = true;
    return route.fulfill({ status: 202, json: { id: jobId, status: 'pending', error_code: null } });
  });
  await page.route(`**/api/v1/jobs/${jobId}`, (route) =>
    route.fulfill({ json: { id: jobId, status: 'queued', error_code: null } }),
  );
  await page.goto(`/#/app/projects/${agent}/materials`);
  await page.getByRole('button', { name: 'Повторить обработку', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/processing\\?job=${jobId}$`));
  await expect(page.getByText('Задание: В очереди', { exact: true })).toBeVisible();
  await expect(page.getByText('100%', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => window.document.documentElement.scrollWidth <= innerWidth)).toBe(
    true,
  );
});

test('готовый документ переиндексируется: ready старой версии не завершает новое задание', async ({
  page,
}) => {
  await setup(page);
  let done = false;
  const jobId = '00000000-0000-4000-8000-000000000315';
  await page.route(`**/api/v1/agents/${agent}/**`, (route) =>
    route.fulfill({
      json: { items: [{ ...document, status: 'ready', version: done ? 2 : 1 }], next_cursor: null },
    }),
  );
  await page.route(`**/api/v1/documents/${document.id}/reindex`, (route) =>
    route.fulfill({ status: 202, json: { id: jobId, status: 'pending', error_code: null } }),
  );
  await page.route(`**/api/v1/jobs/${jobId}`, (route) =>
    route.fulfill({ json: { id: jobId, status: done ? 'completed' : 'queued', error_code: null } }),
  );
  await page.goto(`/#/app/projects/${agent}/materials`);
  await page.getByRole('button', { name: 'Переиндексировать', exact: true }).click();
  await expect(page.getByText('Задание: В очереди', { exact: true })).toBeVisible();
  await expect(page.getByText('Материалы обработаны', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Переиндексировать', exact: true })).toBeDisabled();
  done = true;
  await expect(page.getByText('Материалы обработаны', { exact: true })).toBeVisible({
    timeout: 10000,
  });
});
