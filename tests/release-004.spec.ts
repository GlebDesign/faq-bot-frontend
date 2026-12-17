import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

test.use({ baseURL: 'http://127.0.0.1:5177' });

const account = '00000000-0000-4000-8000-000000000001';
const agent = '00000000-0000-4000-8000-000000000002';
const older = '00000000-0000-4000-8000-000000000003';
const newer = '00000000-0000-4000-8000-000000000004';
const packageID = '00000000-0000-4000-8000-000000000005';
const requestID = '00000000-0000-4000-8000-000000000006';
const messageID = '00000000-0000-4000-8000-000000000007';
const created = '2026-11-29T00:00:00Z';
const project = {
  id: agent,
  name: 'Проект API',
  website: '',
  description: '',
  status: 'draft',
  revision: 1,
  knowledge_revision: 0,
};
const identity = { user_id: 'actor', account_id: account, role: 'owner', audit_read: false };
const list = (items: unknown[]) => ({ items, next_cursor: null });
const conversation = (id: string) => ({ id, agent_id: agent, created_at: created });
const question = 'Что есть в документации?';
const operation = {
  operation_id: 'operation',
  message_id: messageID,
  conversation_id: newer,
  status: 'accepted',
};
const packageRequest = {
  id: requestID,
  package_id: packageID,
  requests: 25,
  status: 'pending',
  reason: null,
  created_at: created,
};

async function session(page: Page, balance = () => 12, role = identity.role) {
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: {
        identity: { ...identity, role },
        csrf_token: 'test-token',
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      },
    }),
  );
  await page.route('**/api/v1/auth/csrf', (route) =>
    route.fulfill({ json: { csrf_token: 'test-token' } }),
  );
  await page.route('**/api/v1/agents?*', (route) => route.fulfill({ json: list([project]) }));
  await page.route(`**/api/v1/agents/${agent}`, (route) => route.fulfill({ json: project }));
  await page.route('**/api/v1/packages/balance', (route) =>
    route.fulfill({
      json: {
        account_id: account,
        remaining_requests: balance(),
        reserved_requests: 0,
        expires_at: null,
        allocations: { active_count: 1, active_requests: 30 },
        usage: { consumed_requests: 0 },
      },
    }),
  );
}

test('чат создаёт диалог и повторяет потерянный запрос с теми же данными после перезагрузки', async ({
  page,
}) => {
  let createdConversation = false;
  let accepted = false;
  let completed = false;
  const sent: unknown[] = [];
  const creates: string[] = [];
  await session(page, () => (completed ? 11 : 12));
  await page.route(`**/api/v1/agents/${agent}/conversations*`, (route) => {
    if (route.request().method() === 'GET')
      return route.fulfill({ json: list(createdConversation ? [conversation(newer)] : []) });
    expect(route.request().postData()).toBeNull();
    creates.push(route.request().headers()['idempotency-key']);
    createdConversation = true;
    if (creates.length === 1) return route.abort('failed');
    return route.fulfill({ status: 201, json: conversation(newer) });
  });
  await page.route(`**/api/v1/conversations/${newer}/messages?*`, (route) =>
    route.fulfill({
      json: list(
        accepted
          ? [
              {
                id: messageID,
                conversation_id: newer,
                question,
                answer: completed ? 'Сохранённый ответ' : null,
                status: completed ? 'completed' : 'accepted',
                created_at: created,
              },
            ]
          : [],
      ),
    }),
  );
  await page.route(`**/api/v1/agents/${agent}/test-chat/messages`, (route) => {
    const request = route.request();
    sent.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
    expect(request.headers()['x-csrf-token']).toBe('test-token');
    if (sent.length === 1) {
      accepted = true;
      return route.abort('failed');
    }
    return route.fulfill({ status: 202, json: operation });
  });
  await page.goto(`/#/app/projects/${agent}/test`);
  await page.getByRole('button', { name: 'Новый диалог' }).click();
  await expect(page.getByRole('alert')).toContainText('Не удалось связаться');
  await page.reload();
  await page.getByRole('button', { name: 'Повторить создание' }).click();
  await expect(page.getByRole('button', { name: 'Новый диалог' })).toBeEnabled();
  expect(creates).toEqual([expect.any(String), creates[0]]);
  await page.getByRole('textbox', { name: 'Тестовый вопрос' }).fill(question);
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(page.getByRole('alert')).toContainText('Не удалось связаться');
  await page.reload();
  const pendingHistory = page.waitForResponse((result) =>
    result.url().includes(`/conversations/${newer}/messages?`),
  );
  await page.getByRole('button', { name: 'Повторить отправку' }).click();
  await pendingHistory;
  const checkAnswer = page.getByRole('button', { name: 'Проверить ответ' });
  await expect(checkAnswer).toBeEnabled();
  await expect(page.getByText('Запрос принят. Ожидаем ответ…')).toBeVisible();
  completed = true;
  await checkAnswer.click();
  await expect(page.getByText('Сохранённый ответ')).toBeVisible();
  await expect(page.getByText(question, { exact: true })).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Баланс обращений' })).toContainText('11');
  await expect(page.getByText('Запрос принят. Ожидаем ответ…')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Тестовый вопрос' })).toBeEnabled();
  expect(sent).toEqual([sent[0], sent[0]]);
  expect(sent[0]).toEqual({
    key: expect.any(String),
    body: { conversation_id: newer, message: question, stream: false },
  });
});

test('при 404 в новом диалоге история предыдущего диалога скрыта', async ({ page }) => {
  await session(page);
  await page.route(`**/api/v1/agents/${agent}/conversations?*`, (route) =>
    route.fulfill({
      json:
        new URL(route.request().url()).searchParams.get('cursor') === 'second page'
          ? list([conversation(older)])
          : { items: [conversation(newer)], next_cursor: 'second page' },
    }),
  );
  await page.route(`**/api/v1/conversations/${newer}/messages?*`, (route) =>
    route.fulfill({
      json: list([
        {
          id: messageID,
          conversation_id: newer,
          question,
          answer: 'Личный ответ',
          status: 'completed',
          created_at: created,
        },
      ]),
    }),
  );
  await page.route(`**/api/v1/conversations/${older}/messages?*`, (route) =>
    route.fulfill({ status: 404, json: { code: 'not_found' } }),
  );
  await page.goto(`/#/app/projects/${agent}/test`);
  await expect(page.getByText('Личный ответ')).toBeVisible();
  await page.getByRole('combobox', { name: 'Диалог', exact: true }).click();
  await page.getByRole('option').nth(1).click();
  await expect(page.getByRole('alert')).toContainText('Данные не найдены');
  await expect(page.getByText('Личный ответ')).toHaveCount(0);
});

test('409 и сохранённая ошибка модели освобождают поле для нового вопроса', async ({ page }) => {
  await session(page);
  await page.route(`**/api/v1/agents/${agent}/conversations?*`, (route) =>
    route.fulfill({ json: list([conversation(newer)]) }),
  );
  await page.route(`**/api/v1/conversations/${newer}/messages?*`, (route) =>
    route.fulfill({ json: list([]) }),
  );
  const keys: string[] = [];
  await page.route(`**/api/v1/agents/${agent}/test-chat/messages`, (route) => {
    keys.push(route.request().headers()['idempotency-key']);
    if (keys.length === 3) return route.abort('failed');
    return keys.length === 1
      ? route.fulfill({ status: 409, json: { error: { code: 'idempotency_conflict' } } })
      : route.fulfill({
          status: 503,
          json: { error: { code: 'ai_unavailable', message: 'Ответ недоступен' } },
        });
  });
  await page.goto(`/#/app/projects/${agent}/test`);
  const field = page.getByRole('textbox', { name: 'Тестовый вопрос' });
  await field.fill('😀'.repeat(4001));
  await expect(page.getByRole('button', { name: 'Отправить' })).toBeDisabled();
  await expect(page.getByRole('alert')).toContainText('4000');
  await field.fill(question);
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(page.getByRole('alert')).toContainText('Запрос конфликтует');
  await field.fill('Другой вопрос');
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(page.getByRole('alert')).toContainText('Ответ недоступен');
  await expect(field).toBeEnabled();
  await field.fill('Можно прекратить повтор?');
  await page.getByRole('button', { name: 'Отправить' }).click();
  await expect(page.getByRole('alert')).toContainText('Не удалось связаться');
  await page.getByRole('button', { name: 'Прекратить повтор и задать другой вопрос' }).click();
  await expect(field).toHaveValue('');
  expect(new Set(keys).size).toBe(3);
});

test('компания подаёт и отменяет заявки, UI показывает ответ сервера', async ({ page }) => {
  let item: typeof packageRequest | undefined;
  let remaining = 12;
  let reads = 0;
  const keys: string[] = [];
  await session(page, () => {
    reads++;
    return remaining;
  });
  await page.route('**/api/v1/packages?*', (route) =>
    route.fulfill({ json: list([{ id: packageID, name: 'Пакет API', requests: 25 }]) }),
  );
  await page.route('**/api/v1/package-requests?*', (route) =>
    route.fulfill({ json: list(item ? [item] : []) }),
  );
  await page.route('**/api/v1/package-requests', (route) => {
    expect(route.request().postDataJSON()).toEqual({ package_id: packageID });
    keys.push(route.request().headers()['idempotency-key']);
    item = packageRequest;
    if (keys.length === 1) return route.abort('failed');
    return route.fulfill({ status: 201, json: item });
  });
  await page.route(`**/api/v1/package-requests/${requestID}`, (route) => {
    if (route.request().method() === 'DELETE') {
      item = { ...packageRequest, status: 'cancelled' };
      return route.fulfill({ status: 409, json: { code: 'conflict' } });
    }
    return route.fulfill({ json: item });
  });
  await page.goto('/#/app/tokens');
  await expect(page.getByRole('link', { name: 'Баланс обращений' })).toContainText('12');
  await page.getByRole('button', { name: 'Подать заявку' }).click();
  await expect(page.getByRole('alert')).toContainText('Не удалось связаться');
  await page.reload();
  await expect(page.getByText('На рассмотрении')).toBeVisible();
  const beforeRetry = reads;
  await page.getByRole('button', { name: 'Повторить подачу' }).click();
  await expect.poll(() => reads).toBeGreaterThan(beforeRetry);
  expect(keys).toEqual([expect.any(String), keys[0]]);
  await expect(page.getByRole('link', { name: 'Баланс обращений' })).toContainText('12');
  await page.getByRole('button', { name: 'Отменить заявку' }).click();
  await expect(page.getByText('Отменена', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Баланс обращений' })).toContainText('12');
  remaining = 17;
  await page.getByRole('button', { name: 'Обновить баланс' }).click();
  await expect(page.getByRole('link', { name: 'Баланс обращений' })).toContainText('17');
  await page.reload();
  await expect(page.getByText('Отменена', { exact: true })).toBeVisible();
});

test('решение оператора проверяет право и повторяет одобрение с тем же ключом', async ({
  page,
}) => {
  let allowed = false;
  let remaining = 12;
  const sent: { key: string; data: unknown }[] = [];
  await session(page, () => remaining);
  await page.route(`**/api/v1/platform/package-requests/${requestID}`, (route) => {
    if (!allowed) return route.fulfill({ status: 403, json: { code: 'forbidden' } });
    const request = route.request();
    const replayed = sent.length > 0;
    sent.push({ key: request.headers()['idempotency-key'], data: request.postDataJSON() });
    if (!replayed) {
      remaining += 25;
      return route.abort('failed');
    }
    return route.fulfill({ json: { ...packageRequest, status: 'approved', replayed } });
  });
  await page.goto('/#/app/platform/package-requests');
  await page.getByLabel('UUID заявки').fill(requestID);
  await page.getByLabel('Идентификатор внешнего заказа').fill('ORD-004');
  await page.getByRole('button', { name: 'Сохранить решение' }).click();
  await expect(page.getByRole('alert')).toContainText('Недостаточно прав');
  await expect(page.getByRole('link', { name: 'Баланс обращений' })).toContainText('12');
  allowed = true;
  await page.getByRole('button', { name: 'Повторить запрос решения' }).click();
  await expect(page.getByRole('alert')).toContainText('Не удалось связаться');
  await page.reload();
  await page.getByRole('button', { name: 'Повторить запрос решения' }).click();
  await expect(page.getByText('Получено ранее сохранённое решение')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Баланс обращений' })).toContainText('37');
  expect(sent).toEqual([sent[0], sent[0]]);
  expect(sent[0]).toEqual({
    key: expect.any(String),
    data: { status: 'approved', basis: { kind: 'external_order', order_id: 'ORD-004' } },
  });
});

test('участнику доступен каталог без запросов баланса и заявок', async ({ page }) => {
  let balanceReads = 0;
  let requestReads = 0;
  await session(
    page,
    () => {
      balanceReads++;
      return 12;
    },
    'member',
  );
  await page.route('**/api/v1/packages?*', (route) =>
    route.fulfill({ json: list([{ id: packageID, name: 'Пакет API', requests: 25 }]) }),
  );
  await page.route('**/api/v1/package-requests?*', (route) => {
    requestReads++;
    return route.fulfill({ status: 403 });
  });
  await page.goto('/#/app/tokens');
  await expect(page.getByText('Пакет API')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Подать заявку' })).toHaveCount(0);
  expect([balanceReads, requestReads]).toEqual([0, 0]);
});

test('оператор передаёт основание ручной выдачи и причину отказа', async ({ page }) => {
  await session(page);
  const bodies: unknown[] = [];
  await page.route(`**/api/v1/platform/package-requests/${requestID}`, (route) => {
    const body = route.request().postDataJSON();
    bodies.push(body);
    return route.fulfill({
      json: {
        ...packageRequest,
        status: body.status,
        reason: body.reason ?? null,
        replayed: false,
      },
    });
  });
  await page.goto('/#/app/platform/package-requests');
  await page.getByLabel('UUID заявки').fill(requestID);
  await page.getByRole('combobox', { name: 'Действие', exact: true }).click();
  await page.getByRole('option', { name: 'Выдать пакет вручную', exact: true }).click();
  await page.getByRole('combobox', { name: 'Код выдачи', exact: true }).click();
  await page.getByRole('option', { name: 'Поддержка', exact: true }).click();
  await page.getByLabel('UUID внутренней записи').fill(older);
  await page.getByRole('button', { name: 'Сохранить решение' }).click();
  await expect(page.getByText('Одобрена', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Заполнить новое решение' }).click();
  await page.getByRole('combobox', { name: 'Действие', exact: true }).click();
  await page.getByRole('option', { name: 'Отклонить заявку', exact: true }).click();
  await page.getByRole('combobox', { name: 'Причина', exact: true }).click();
  await page.getByRole('option', { name: 'Дублирующая заявка', exact: true }).click();
  await page.getByRole('button', { name: 'Сохранить решение' }).click();
  await expect(page.getByText('Отклонена', { exact: true })).toBeVisible();
  expect(bodies).toEqual([
    {
      status: 'approved',
      basis: { kind: 'manual_grant', service_code: 'support', reference_id: older },
    },
    { status: 'rejected', reason: 'duplicate_request' },
  ]);
});

test('чат сам читает готовый ответ без повторной отправки вопроса', async ({ page }) => {
  await session(page);
  let sent = 0;
  let reads = 0;
  await page.route(`**/api/v1/agents/${agent}/conversations*`, (route) =>
    route.fulfill({ json: list([conversation(newer)]) }),
  );
  await page.route(`**/api/v1/conversations/${newer}/messages?*`, (route) => {
    if (!sent) return route.fulfill({ json: list([]) });
    reads++;
    return route.fulfill({
      json: list([
        {
          id: messageID,
          conversation_id: newer,
          question,
          status: reads >= 2 ? 'completed' : 'generating',
          answer: reads >= 2 ? 'Готовый ответ после ожидания.' : null,
          created_at: created,
        },
      ]),
    });
  });
  await page.route(`**/api/v1/agents/${agent}/test-chat/messages`, (route) => {
    sent++;
    return route.fulfill({ status: 202, json: operation });
  });
  await page.goto(`/#/app/projects/${agent}/test`);
  await page.getByLabel('Тестовый вопрос').fill(question);
  await page.getByRole('button', { name: 'Отправить', exact: true }).click();
  await expect(page.getByText('Готовый ответ после ожидания.', { exact: true })).toBeVisible({
    timeout: 12000,
  });
  expect(sent).toBe(1);
  await expect(page.getByLabel('Тестовый вопрос')).toBeVisible();
});

test('чат ждёт AI дольше десяти секунд и показывает итоговый ответ', async ({ page }) => {
  await session(page);
  await page.route(`**/api/v1/agents/${agent}/conversations*`, (route) =>
    route.fulfill({ json: list([conversation(newer)]) }),
  );
  await page.route(`**/api/v1/conversations/${newer}/messages?*`, (route) =>
    route.fulfill({ json: list([]) }),
  );
  await page.route(`**/api/v1/agents/${agent}/test-chat/messages`, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 11000));
    await route.fulfill({
      json: {
        message_id: messageID,
        conversation_id: newer,
        status: 'completed',
        answer: 'Ответ после долгой генерации.',
        remaining_requests: 11,
        sources: [],
      },
    });
  });
  await page.goto(`/#/app/projects/${agent}/test`);
  await page.getByLabel('Тестовый вопрос').fill(question);
  await page.getByRole('button', { name: 'Отправить', exact: true }).click();
  await expect(page.getByText('Ответ после долгой генерации.', { exact: true })).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('некорректные данные чата и баланса не ломают кабинет и не показывают чужую историю', async ({
  page,
}) => {
  await session(page);
  await page.route(`**/api/v1/agents/${agent}/conversations*`, (route) =>
    route.fulfill({ json: list([conversation(newer)]) }),
  );
  await page.route(`**/api/v1/conversations/${newer}/messages?*`, (route) =>
    route.fulfill({
      json: list([
        {
          id: messageID,
          conversation_id: older,
          question: 'Чужой секретный вопрос',
          answer: 'Чужой ответ',
          status: 'completed',
          created_at: created,
        },
      ]),
    }),
  );
  await page.route('**/api/v1/packages/balance', (route) =>
    route.fulfill({ json: { account_id: account, remaining_requests: 'не число' } }),
  );
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`/#/app/projects/${agent}/test`);
  await expect(page.getByRole('alert')).toContainText('Не удалось прочитать данные чата');
  await expect(page.getByText('Чужой секретный вопрос')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Баланс обращений' })).toContainText('—');
  expect(errors).toEqual([]);
});

test('ссылка на пополнение открывает оператору заполненную заявку, права проверяет API', async ({
  page,
}) => {
  await session(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          (window as Window & { copiedLink?: string }).copiedLink = value;
        },
      },
    });
  });
  await page.route('**/api/v1/packages?*', (route) =>
    route.fulfill({ json: list([{ id: packageID, name: 'Пакет', requests: 25 }]) }),
  );
  await page.route('**/api/v1/package-requests?*', (route) =>
    route.fulfill({ json: list([packageRequest]) }),
  );
  await page.route(`**/api/v1/platform/package-requests/${requestID}`, (route) =>
    route.fulfill({ status: 403, json: { code: 'forbidden', message: 'Нет доступа' } }),
  );
  await page.goto('/#/app/tokens');
  await page.getByRole('button', { name: 'Ссылка для оператора', exact: true }).click();
  const link = await page.evaluate(() => (window as Window & { copiedLink?: string }).copiedLink!);
  expect(link).toContain(`/app/platform/package-requests?id=${requestID}`);
  await page.goto(link);
  await expect(page.getByLabel('UUID заявки', { exact: true })).toHaveValue(requestID);
  await page.getByLabel('Идентификатор внешнего заказа').fill('ORDER-123');
  await page.getByRole('button', { name: 'Сохранить решение' }).click();
  await expect(page.getByRole('alert')).toContainText('Недостаточно прав');
});

test('ответ кабинетного чата показывает проверенную сервером цитату', async ({ page }) => {
  await session(page);
  await page.route(`**/api/v1/agents/${agent}/conversations*`, (route) =>
    route.fulfill({ json: list([conversation(newer)]) }),
  );
  await page.route(`**/api/v1/conversations/${newer}/messages?*`, (route) =>
    route.fulfill({ json: list([]) }),
  );
  await page.route(`**/api/v1/agents/${agent}/test-chat/messages`, (route) =>
    route.fulfill({
      json: {
        message_id: messageID,
        conversation_id: newer,
        status: 'completed',
        answer: 'Доставка занимает три дня.',
        has_answer: true,
        knowledge_revision: 2,
        remaining_requests: 11,
        sources: [
          {
            citation_id: 'cite_1',
            display_name: 'delivery.txt',
            locator: 'Фрагмент 1',
            excerpt: 'Доставка по Воронежу занимает три дня.',
            document_id: packageID,
            document_version: 1,
            knowledge_revision: 2,
          },
        ],
      },
    }),
  );
  await page.goto(`/#/app/projects/${agent}/test`);
  await page.getByLabel('Тестовый вопрос').fill('Сколько занимает доставка?');
  await page.getByRole('button', { name: 'Отправить', exact: true }).click();
  await expect(page.getByText('Доставка занимает три дня.', { exact: true })).toBeVisible();
  const sources = page.getByRole('region', { name: 'Источники ответа' });
  await sources.getByText('delivery.txt · Фрагмент 1', { exact: true }).click();
  await expect(
    sources.getByText('Доставка по Воронежу занимает три дня.', { exact: true }),
  ).toBeVisible();
});
