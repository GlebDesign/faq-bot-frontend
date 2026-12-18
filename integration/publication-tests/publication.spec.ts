import { test, expect } from '@playwright/test';
import type { Page, Route } from '@playwright/test';
import type { Agent } from '../../src/api/contracts';

const id = '00000000-0000-4000-8000-000000000701';
const dialog = '00000000-0000-4000-8000-000000000702';
const account = '00000000-0000-4000-8000-000000000703';
const publicId = 'public-bot-not-private-agent-id';
const csrf = 'publication-csrf-token';
type PublishCall = {
  key: string;
  data: { knowledge_revision: number; config_revision: number; public_sources_enabled: boolean };
};
async function setup(page: Page, role = 'owner') {
  const state = {
    agent: {
      id,
      account_id: account,
      name: 'Бот магазина',
      website: '',
      description: '',
      public_id: publicId,
      status: 'draft',
      revision: 1,
      knowledge_revision: 2,
      active_knowledge_revision: 2,
      config_revision: 1,
      published_config_revision: 0,
      public_sources_enabled: false,
    } as Agent,
    calls: [] as PublishCall[],
    sends: 0,
    onPublish: undefined as ((route: Route, call: PublishCall) => Promise<void>) | undefined,
  };
  const published = () => {
    const call = state.calls.at(-1)!;
    state.agent = {
      ...state.agent,
      status: 'published',
      revision: state.agent.revision + 1,
      active_knowledge_revision: call.data.knowledge_revision,
      published_config_revision: call.data.config_revision,
      public_sources_enabled: call.data.public_sources_enabled,
    };
    return state.agent;
  };
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          sessionStorage.setItem('test-copied-link', value);
        },
      },
    });
  });
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (!path.startsWith('/api/v1/')) return route.continue();
    if (path === '/api/v1/auth/session')
      return route.fulfill({
        json: {
          identity: { user_id: 'publication-user', account_id: account, role, audit_read: false },
          expires_at: new Date(Date.now() + 3600000).toISOString(),
          csrf_token: csrf,
        },
      });
    if (path === '/api/v1/packages/balance')
      return route.fulfill({ json: { remaining_requests: 25, allocations: { active_count: 1 } } });
    if (path === '/api/v1/agents')
      return route.fulfill({ json: { items: [state.agent], next_cursor: null } });
    if (path === `/api/v1/agents/${id}`) return route.fulfill({ json: state.agent });
    if (path === `/api/v1/agents/${id}/publish`) {
      expect(request.method()).toBe('POST');
      expect(request.headers()['x-csrf-token']).toBe(csrf);
      expect(request.headers()['idempotency-key']).toBeTruthy();
      const call = { key: request.headers()['idempotency-key'], data: request.postDataJSON() };
      state.calls.push(call);
      if (state.onPublish) return state.onPublish(route, call);
      return route.fulfill({ json: published() });
    }
    if (path === `/api/v1/agents/${id}/conversations`)
      return route.fulfill({
        json: {
          items: [{ id: dialog, agent_id: id, created_at: '2026-12-18T00:00:00Z' }],
          next_cursor: null,
        },
      });
    if (path === `/api/v1/conversations/${dialog}/messages`)
      return route.fulfill({ json: { items: [], next_cursor: null } });
    if (path === `/api/v1/agents/${id}/test-chat/messages`) {
      state.sends++;
      return route.fulfill({
        status: 202,
        json: {
          operation_id: 'operation',
          message_id: 'message',
          conversation_id: dialog,
          status: 'accepted',
        },
      });
    }
    if (path === `/api/v1/agents/${id}/documents`)
      return route.fulfill({ json: { items: [], next_cursor: null } });
    return route.fulfill({ status: 404, json: { code: 'not_found', message: 'Not found' } });
  });
  return { state, published };
}
const open = (page: Page) => page.goto(`/#/app/projects/${id}/test`);

test('Публикация: свежие ревизии, CSRF, статус, разблокировка чата и ссылка по public_id', async ({
  page,
}) => {
  const { state } = await setup(page);
  await open(page);
  const question = page.getByRole('textbox', { name: 'Тестовый вопрос' });
  await expect(question).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Новый диалог', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Отправить', exact: true })).toBeDisabled();
  await expect(page.getByText('Отправка вопросов недоступна:', { exact: false })).toBeVisible();
  await expect(page.getByLabel('Ссылка на публичный виджет')).toHaveCount(0);
  state.agent.knowledge_revision = 9;
  state.agent.config_revision = 7;
  await page.getByRole('button', { name: 'Опубликовать бота', exact: true }).click();
  await expect(question).toBeEnabled();
  expect(state.calls).toHaveLength(1);
  expect(state.calls[0].data).toEqual({
    knowledge_revision: 9,
    config_revision: 7,
    public_sources_enabled: true,
  });
  await expect(page.locator('.project-identity .badge')).toHaveText('Активен');
  const link = `http://127.0.0.1:5174/#/widget/${publicId}`;
  await expect(page.getByLabel('Ссылка на публичный виджет')).toHaveValue(link);
  await page.getByRole('button', { name: 'Скопировать ссылку', exact: true }).click();
  expect(await page.evaluate(() => sessionStorage.getItem('test-copied-link'))).toBe(link);
  await question.fill('Какие сроки доставки?');
  await page.getByRole('button', { name: 'Отправить', exact: true }).click();
  await expect.poll(() => state.sends).toBe(1);
  await page.reload();
  await expect(page.getByLabel('Ссылка на публичный виджет')).toHaveValue(link);
});

test('Конфликт ревизий: нет ложной публикации, новый запрос получает свежие версии', async ({
  page,
}) => {
  const { state, published } = await setup(page);
  state.onPublish = async (route) => {
    if (state.calls.length === 1) {
      state.agent.knowledge_revision = 12;
      state.agent.config_revision = 8;
      return route.fulfill({
        status: 409,
        json: { code: 'revision_conflict', message: 'Changed' },
      });
    }
    return route.fulfill({ json: published() });
  };
  await open(page);
  await page.getByRole('button', { name: 'Опубликовать бота', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Материалы или настройки изменились');
  await expect(page.getByRole('textbox', { name: 'Тестовый вопрос' })).toBeDisabled();
  await page.getByRole('button', { name: 'Опубликовать бота', exact: true }).click();
  await expect(page.getByLabel('Ссылка на публичный виджет')).toBeVisible();
  expect(state.calls[1].data).toEqual({
    knowledge_revision: 12,
    config_revision: 8,
    public_sources_enabled: true,
  });
  expect(state.calls[1].key).not.toBe(state.calls[0].key);
});

test('Сетевой сбой: после reload повторяется тот же запрос и ключ', async ({ page }) => {
  const { state, published } = await setup(page);
  state.onPublish = async (route) =>
    state.calls.length === 1 ? route.abort('failed') : route.fulfill({ json: published() });
  await open(page);
  await page.getByRole('button', { name: 'Опубликовать бота', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Не удалось связаться');
  await page.reload();
  await page.getByRole('button', { name: 'Повторить публикацию', exact: true }).click();
  await expect(page.getByLabel('Ссылка на публичный виджет')).toBeVisible();
  expect(state.calls).toHaveLength(2);
  expect(state.calls[1]).toEqual(state.calls[0]);
});

for (const [status, text] of [
  [422, 'Материалы ещё не готовы'],
  [403, 'только владелец или администратор'],
  [503, 'временно недоступна'],
] as const)
  test(`Ошибка публикации ${status} видна пользователю, чат остаётся заблокирован`, async ({
    page,
  }) => {
    const { state } = await setup(page);
    state.onPublish = async (route) =>
      route.fulfill({ status, json: { code: 'publication_error', message: 'Publication failed' } });
    await open(page);
    await page.getByRole('button', { name: 'Опубликовать бота', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText(text);
    await expect(page.getByRole('textbox', { name: 'Тестовый вопрос' })).toBeDisabled();
    await expect(page.getByLabel('Ссылка на публичный виджет')).toHaveCount(0);
    expect(state.sends).toBe(0);
  });

test('Без материалов публикация не отправляется; участнику недоступна кнопка', async ({ page }) => {
  const { state } = await setup(page);
  state.agent.knowledge_revision = 0;
  await open(page);
  await page.getByRole('button', { name: 'Опубликовать бота', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Сначала добавьте материалы');
  expect(state.calls).toHaveLength(0);
  await page.unrouteAll();
  await setup(page, 'member');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Опубликовать бота', exact: true })).toHaveCount(0);
  await expect(
    page.getByText('Попросите владельца или администратора опубликовать бота.'),
  ).toBeVisible();
});

test('Некорректный ответ сервера не меняет draft на published; мобильная ширина', async ({
  page,
}) => {
  const { state } = await setup(page);
  state.onPublish = async (route) => route.fulfill({ json: state.agent });
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await page.getByRole('button', { name: 'Опубликовать бота', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Сервер не подтвердил публикацию');
  await expect(page.getByRole('textbox', { name: 'Тестовый вопрос' })).toBeDisabled();
  const row = page.locator('.project-publication');
  await expect(row).toBeVisible();
  expect(await row.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(390);
});
