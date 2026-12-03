import { createHmac, randomBytes, randomUUID, scryptSync } from 'node:crypto';

import { recordAudit } from './service.mjs';

// Local fixtures and HTTP behavior follow REST draft.4, backend PR #16 (6139d558).
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const reasons = ['order_unconfirmed', 'invalid_request', 'duplicate_request'];
const now = () => new Date().toISOString();

export function ensureCabinetAccount(state, accountId) {
  if (state.cabinetAccounts.includes(accountId)) return;
  state.cabinetAccounts.push(accountId);
  state.allocations.push({
    accountId,
    requests: 25,
    expiresAt: new Date(Date.now() + 14 * 86400000).toISOString(),
  });
}

export function upgradeCabinetState(state) {
  state.catalog ??= [
    { id: '00000000-0000-4000-8000-000000000201', name: 'Стартовый', requests: 1000 },
    { id: '00000000-0000-4000-8000-000000000202', name: 'Для команды', requests: 5000 },
    { id: '00000000-0000-4000-8000-000000000203', name: 'Для бизнеса', requests: 10000 },
  ];
  state.conversations ??= [];
  state.messages ??= [];
  state.packageRequests ??= [];
  state.allocations ??= [];
  state.cabinetAccounts ??= [];
  state.packageBases ??= [];
  const owner = state.users.find((user) => user.email === 'demo@example.com');
  for (const [email, role, accountId, operator] of [
    ['admin@example.com', 'admin', owner?.accountId, false],
    ['member@example.com', 'member', owner?.accountId, false],
    ['operator@example.com', 'owner', undefined, true],
  ]) {
    if (state.users.some((user) => user.email.toLowerCase() === email)) continue;
    const salt = randomBytes(32).toString('hex');
    state.users.push({
      id: randomUUID(),
      accountId: accountId || randomUUID(),
      email,
      role,
      platformPackageManage: operator,
      salt,
      passwordHash: scryptSync('demopassword', salt, 32).toString('hex'),
    });
  }
  for (const user of state.users) ensureCabinetAccount(state, user.accountId);
}

export function createCabinetHandler({
  getState,
  transaction,
  sessionFor,
  checkOrigin,
  checkCSRF,
  readBody,
  send,
  method,
  HttpError,
  hash,
  findAgent,
}) {
  const fail = (status, code, message) => {
    throw new HttpError(status, code, message);
  };
  const invalid = () => fail(400, 'invalid_request', 'Некорректный запрос');
  const missing = () => fail(404, 'not_found', 'Ресурс не найден');
  const forbidden = () => fail(403, 'forbidden', 'Запрос запрещён');
  const conflict = () => fail(409, 'conflict', 'Статус заявки уже изменён');
  const exact = (value, fields) =>
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((key) => Object.hasOwn(value, key));
  const string = (value) => typeof value === 'string' && value.isWellFormed();

  function scope(request, mutation = false) {
    checkOrigin(request);
    const session = sessionFor(request);
    if (!session?.identity) fail(401, 'unauthorized', 'Вход не выполнен');
    if (mutation) checkCSRF(request, session);
    return session.identity;
  }
  function manage(identity) {
    if (!['owner', 'admin'].includes(identity.role)) forbidden();
  }
  function operator(identity) {
    if (!getState().users.find((user) => user.id === identity.user_id)?.platformPackageManage)
      forbidden();
  }
  function key(request) {
    const value = request.headers['idempotency-key'];
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) invalid();
    return value;
  }
  async function object(request, fields, limit = 4096) {
    if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
      invalid();
    let value;
    try {
      value = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(await readBody(request, limit)),
      );
    } catch {
      invalid();
    }
    if (!exact(value, fields)) invalid();
    return value;
  }
  async function empty(request) {
    await readBody(request, 0);
  }
  function noQuery(url) {
    if (url.search) invalid();
  }
  function agent(identity, id) {
    if (!uuid.test(id)) missing();
    return findAgent(getState(), identity.account_id, id);
  }
  function conversation(identity, id) {
    const item = getState().conversations.find(
      (item) =>
        item.data.id === id &&
        item.accountId === identity.account_id &&
        item.userId === identity.user_id,
    );
    if (!item) missing();
    agent(identity, item.data.agent_id);
    return item;
  }
  function packageRequest(state, identity, id) {
    const item = state.packageRequests.find(
      (item) => item.data.id === id && item.accountId === identity.account_id,
    );
    if (!item) missing();
    return item;
  }
  function signature(value) {
    return createHmac('sha256', getState().cursorKey).update(value).digest('base64url');
  }
  function page(request, response, url, identity, resource, parent, items, ascending = false) {
    for (const name of url.searchParams.keys()) {
      if (!['limit', 'cursor'].includes(name) || url.searchParams.getAll(name).length !== 1)
        invalid();
    }
    const rawLimit = url.searchParams.get('limit') ?? '20';
    const limit = /^\d+$/.test(rawLimit) ? Number(rawLimit) : NaN;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) invalid();
    const context = JSON.stringify([identity.account_id, identity.user_id, resource, parent]);
    let position;
    const cursor = url.searchParams.get('cursor');
    if (cursor !== null) {
      if (!cursor || cursor.length > 512) invalid();
      try {
        const [payload, signed, extra] = cursor.split('.');
        if (extra || signed !== signature(payload)) invalid();
        position = JSON.parse(Buffer.from(payload, 'base64url').toString());
        if (position.context !== context || !string(position.id) || !string(position.time))
          invalid();
      } catch {
        invalid();
      }
    }
    const sorted = [...items].sort((a, b) =>
      ascending
        ? a.id.localeCompare(b.id)
        : b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id),
    );
    const filtered = position
      ? sorted.filter((item) =>
          ascending
            ? item.id > position.id
            : item.created_at < position.time ||
              (item.created_at === position.time && item.id < position.id),
        )
      : sorted;
    const result = filtered.slice(0, limit);
    let next = null;
    if (filtered.length > limit) {
      const last = result.at(-1);
      const payload = Buffer.from(
        JSON.stringify({ context, id: last.id, time: last.created_at ?? '' }),
      ).toString('base64url');
      next = `${payload}.${signature(payload)}`;
    }
    send(response, 200, { items: result, next_cursor: next });
  }
  function replay(next, identity, resource, operationKey, payload, create) {
    const cacheKey = hash(
      JSON.stringify(['cabinet', identity.account_id, identity.user_id, resource, operationKey]),
    );
    const fingerprint = hash(JSON.stringify(payload));
    const previous = next.replays[cacheKey];
    if (previous) {
      if (previous.fingerprint !== fingerprint)
        fail(409, 'idempotency_conflict', 'Ключ операции уже использован');
      return { value: structuredClone(previous.value), replayed: true };
    }
    const value = create();
    next.replays[cacheKey] = { fingerprint, value: structuredClone(value) };
    return { value, replayed: false };
  }
  function balance(identity) {
    const allocations = getState().allocations.filter(
      (item) =>
        item.accountId === identity.account_id &&
        (!item.expiresAt || Date.parse(item.expiresAt) > Date.now()),
    );
    const total = allocations.reduce((value, item) => value + item.requests, 0);
    const dates = allocations
      .map((item) => item.expiresAt)
      .filter(Boolean)
      .sort();
    return {
      account_id: identity.account_id,
      remaining_requests: total,
      reserved_requests: 0,
      expires_at: dates[0] ?? null,
      allocations: { active_count: allocations.length, active_requests: total },
      usage: { consumed_requests: 0 },
    };
  }

  return async function cabinet(request, response, url) {
    const conversations = /^\/api\/v1\/agents\/([^/]+)\/conversations$/.exec(url.pathname);
    const messages = /^\/api\/v1\/agents\/([^/]+)\/test-chat\/messages$/.exec(url.pathname);
    const history = /^\/api\/v1\/conversations\/([^/]+)\/messages$/.exec(url.pathname);
    const requestItem = /^\/api\/v1\/package-requests\/([^/]+)$/.exec(url.pathname);
    const decision = /^\/api\/v1\/platform\/package-requests\/([^/]+)$/.exec(url.pathname);
    const catalog = url.pathname === '/api/v1/packages';
    const quota = url.pathname === '/api/v1/packages/balance';
    const requests = url.pathname === '/api/v1/package-requests';
    if (
      !conversations &&
      !messages &&
      !history &&
      !requestItem &&
      !decision &&
      !catalog &&
      !quota &&
      !requests
    )
      return false;
    method(
      request,
      response,
      conversations || requests
        ? ['GET', 'POST']
        : requestItem
          ? ['GET', 'DELETE']
          : messages
            ? ['POST']
            : decision
              ? ['PATCH']
              : ['GET'],
    );
    const mutation = request.method !== 'GET';
    const identity = scope(request, mutation);
    if (!catalog && !decision) manage(identity);
    if (decision) operator(identity);
    if (mutation || quota || requestItem) noQuery(url);

    if (conversations) {
      agent(identity, conversations[1]);
      if (!mutation)
        page(
          request,
          response,
          url,
          identity,
          'conversations',
          conversations[1],
          getState()
            .conversations.filter(
              (item) =>
                item.accountId === identity.account_id &&
                item.userId === identity.user_id &&
                item.data.agent_id === conversations[1],
            )
            .map((item) => item.data),
        );
      else {
        const operationKey = key(request);
        await empty(request);
        scope(request, true);
        agent(identity, conversations[1]);
        const result = transaction((next) =>
          replay(next, identity, `conversation:${conversations[1]}`, operationKey, null, () => {
            const data = { id: randomUUID(), agent_id: conversations[1], created_at: now() };
            next.conversations.push({
              data,
              accountId: identity.account_id,
              userId: identity.user_id,
            });
            return data;
          }),
        );
        send(response, 201, result.value);
      }
    } else if (history) {
      conversation(identity, history[1]);
      page(
        request,
        response,
        url,
        identity,
        'messages',
        history[1],
        getState()
          .messages.filter((item) => item.data.conversation_id === history[1])
          .map((item) => item.data),
      );
    } else if (messages) {
      agent(identity, messages[1]);
      const operationKey = key(request);
      const input = await object(request, ['conversation_id', 'message', 'stream'], 1048576);
      if (
        !string(input.conversation_id) ||
        !string(input.message) ||
        input.stream !== false ||
        input.message.includes('\0') ||
        /^\p{White_Space}*$/u.test(input.message) ||
        [...input.message].length > 4000
      )
        invalid();
      scope(request, true);
      const dialog = conversation(identity, input.conversation_id);
      if (dialog.data.agent_id !== messages[1]) missing();
      const result = transaction((next) =>
        replay(
          next,
          identity,
          `message:${messages[1]}`,
          operationKey,
          { conversation_id: input.conversation_id, message: input.message },
          () => {
            const data = {
              id: randomUUID(),
              conversation_id: input.conversation_id,
              status: 'accepted',
              question: input.message,
              answer: null,
              created_at: now(),
            };
            const operation = {
              operation_id: randomUUID(),
              message_id: data.id,
              conversation_id: input.conversation_id,
              status: 'accepted',
            };
            next.messages.push({ data, operation });
            return operation;
          },
        ),
      );
      response.setHeader('Retry-After', '1');
      send(response, 202, result.value);
    } else if (catalog) {
      page(request, response, url, identity, 'packages', '', getState().catalog, true);
    } else if (quota) {
      send(response, 200, balance(identity));
    } else if (requests && !mutation) {
      page(
        request,
        response,
        url,
        identity,
        'package-requests',
        '',
        getState()
          .packageRequests.filter((item) => item.accountId === identity.account_id)
          .map((item) => item.data),
      );
    } else if (requests) {
      const operationKey = key(request);
      const input = await object(request, ['package_id']);
      if (!string(input.package_id) || !uuid.test(input.package_id)) invalid();
      scope(request, true);
      const result = transaction((next) =>
        replay(next, identity, 'package-request', operationKey, input.package_id, () => {
          const pack = next.catalog.find((item) => item.id === input.package_id);
          if (!pack) missing();
          const data = {
            id: randomUUID(),
            package_id: pack.id,
            requests: pack.requests,
            status: 'pending',
            reason: null,
            created_at: now(),
          };
          next.packageRequests.push({ accountId: identity.account_id, data });
          recordAudit(next, identity, 'package.requested', 'package_request', data.id, 'pending');
          return data;
        }),
      );
      send(response, 201, result.value);
    } else if (requestItem) {
      if (!mutation) send(response, 200, packageRequest(getState(), identity, requestItem[1]).data);
      else {
        await empty(request);
        scope(request, true);
        const item = transaction((next) => {
          const item = packageRequest(next, identity, requestItem[1]);
          if (!['pending', 'cancelled'].includes(item.data.status)) conflict();
          if (item.data.status !== 'cancelled')
            recordAudit(
              next,
              identity,
              'package.request_cancelled',
              'package_request',
              item.data.id,
            );
          item.data.status = 'cancelled';
          return item.data;
        });
        send(response, 200, item);
      }
    } else if (decision) {
      const operationKey = key(request);
      let input;
      try {
        input = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await readBody(request, 4096)),
        );
      } catch {
        invalid();
      }
      if (
        request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json'
      )
        invalid();
      let normalized;
      if (
        input?.status === 'rejected' &&
        exact(input, ['status', 'reason']) &&
        reasons.includes(input.reason)
      )
        normalized = { status: 'rejected', reason: input.reason };
      else if (input?.status === 'approved' && exact(input, ['status', 'basis'])) {
        const basis = input.basis;
        if (
          basis?.kind === 'external_order' &&
          exact(basis, ['kind', 'order_id']) &&
          string(basis.order_id) &&
          /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(basis.order_id)
        )
          normalized = {
            status: 'approved',
            basis: { kind: 'external_order', order_id: basis.order_id },
          };
        if (
          basis?.kind === 'manual_grant' &&
          exact(basis, ['kind', 'service_code', 'reference_id']) &&
          ['demo', 'support', 'correction'].includes(basis.service_code) &&
          string(basis.reference_id) &&
          uuid.test(basis.reference_id)
        )
          normalized = {
            status: 'approved',
            basis: {
              kind: 'manual_grant',
              service_code: basis.service_code,
              reference_id: basis.reference_id,
            },
          };
      }
      if (!normalized) invalid();
      scope(request, true);
      operator(identity);
      const result = transaction((next) =>
        replay(next, identity, `decision:${decision[1]}`, operationKey, normalized, () => {
          const item = next.packageRequests.find((item) => item.data.id === decision[1]);
          if (!item) missing();
          if (item.data.status !== 'pending') conflict();
          if (normalized.status === 'approved') {
            const basis = JSON.stringify(normalized.basis);
            if (next.packageBases.includes(basis)) conflict();
            next.packageBases.push(basis);
            next.allocations.push({
              accountId: item.accountId,
              requests: item.data.requests,
              expiresAt: null,
            });
          }
          recordAudit(
            next,
            identity,
            normalized.status === 'approved'
              ? 'package.request_approved'
              : 'package.request_rejected',
            'package_request',
            item.data.id,
            normalized.status === 'approved' ? 'success' : 'denied',
            item.accountId,
          );
          item.data.status = normalized.status;
          item.data.reason = normalized.reason ?? null;
          return structuredClone(item.data);
        }),
      );
      send(response, 200, { ...result.value, replayed: result.replayed });
    }
    return true;
  };
}
