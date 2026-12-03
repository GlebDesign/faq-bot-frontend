import { createHmac, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { widgetDefaults } from './widget.mjs';

// Contract-only substitute for planned visitor/contact routes, backend dev 195c70f.
const day = 86400000;
const id = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const email = (value) =>
  typeof value === 'string' &&
  value.length <= 254 &&
  /^[A-Za-z0-9_+%-]+(\.[A-Za-z0-9_+%-]+)*@[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(
    value,
  );
export function upgradeContactState(state) {
  state.visitorSessions ??= {};
  state.visitorMessages ??= [];
  state.contactRequests ??= [];
  state.widgetConfigs ??= {};
  let owner = state.users.find((u) => u.email === 'company@example.com');
  if (!owner) {
    const salt = randomBytes(32).toString('hex');
    owner = {
      id: randomUUID(),
      accountId: randomUUID(),
      email: 'company@example.com',
      role: 'owner',
      salt,
      passwordHash: scryptSync('demopassword', salt, 32).toString('hex'),
    };
    state.users.push(owner);
  }
  if (!state.users.some((u) => u.email === 'company-member@example.com')) {
    const salt = randomBytes(32).toString('hex');
    state.users.push({
      id: randomUUID(),
      accountId: owner.accountId,
      email: 'company-member@example.com',
      role: 'member',
      salt,
      passwordHash: scryptSync('demopassword', salt, 32).toString('hex'),
    });
  }
  for (const [agentId, publicId, name] of [
    ['00000000-0000-4000-8000-000000000301', 'demo-faq', 'Сайт компании'],
    ['00000000-0000-4000-8000-000000000302', 'demo-faq-2', 'Второй сайт компании'],
  ]) {
    if (state.agents.some((a) => a.data.id === agentId)) continue;
    state.agents.push({
      createdAt: Date.now(),
      data: {
        id: agentId,
        account_id: owner.accountId,
        public_id: publicId,
        name,
        website: 'example.invalid',
        description: '',
        status: 'published',
        revision: 1,
        knowledge_revision: 1,
        active_knowledge_revision: 1,
        config_revision: 1,
        published_config_revision: 1,
        public_sources_enabled: false,
      },
    });
    state.widgetConfigs[agentId] = {
      ...widgetDefaults(),
      name: 'Помощник компании',
      primary_color: '#FF5A36',
    };
  }
}
export function createContactHandler({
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
  origin,
}) {
  const fail = (status, code, message) => {
    throw new HttpError(status, code, message);
  };
  const invalid = () => fail(400, 'invalid_request', 'Некорректный запрос');
  const missing = () => fail(404, 'not_found', 'Ресурс не найден');
  const exact = (value, fields) =>
    value &&
    !Array.isArray(value) &&
    typeof value === 'object' &&
    Object.keys(value).length === fields.length &&
    fields.every((key) => Object.hasOwn(value, key));
  async function body(req, fields) {
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
      invalid();
    let value;
    try {
      value = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(await readBody(req, 32768)),
      );
    } catch {
      invalid();
    }
    if (!exact(value, fields)) invalid();
    return value;
  }
  const key = (req) => {
    const value = req.headers['idempotency-key'];
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) invalid();
    return value;
  };
  function visitor(req) {
    if (req.headers.origin && req.headers.origin !== origin)
      fail(403, 'forbidden', 'Запрос запрещён');
    const match = /^Bearer (\S+)$/.exec(req.headers.authorization || '');
    if (!match) fail(401, 'unauthorized', 'Сессия отсутствует');
    const tokenHash = hash(match[1]);
    const session = getState().visitorSessions[tokenHash];
    if (!session || Date.parse(session.expiresAt) <= Date.now())
      fail(401, 'unauthorized', 'Сессия истекла');
    const agent = getState().agents.find(
      (a) =>
        a.data.id === session.agentId &&
        a.data.account_id === session.accountId &&
        a.data.status === 'published',
    );
    if (!agent) missing();
    return { ...session, tokenHash };
  }
  function cabinet(req, mutation = false) {
    checkOrigin(req);
    const session = sessionFor(req);
    if (!session?.identity) fail(401, 'unauthorized', 'Вход не выполнен');
    if (mutation) checkCSRF(req, session);
    return session.identity;
  }
  const sign = (raw) => createHmac('sha256', getState().cursorKey).update(raw).digest('base64url');
  function page(res, url, context, items, ascending = false) {
    for (const name of url.searchParams.keys())
      if (!['limit', 'cursor'].includes(name) || url.searchParams.getAll(name).length !== 1)
        invalid();
    const rawLimit = url.searchParams.get('limit') ?? '20';
    const limit = /^\d+$/.test(rawLimit) ? Number(rawLimit) : NaN;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) invalid();
    let cursor = null;
    const raw = url.searchParams.get('cursor');
    if (raw !== null) {
      try {
        if (!raw || raw.length > 512) invalid();
        const [payload, signature, extra] = raw.split('.');
        if (extra || signature !== sign(payload)) invalid();
        cursor = JSON.parse(Buffer.from(payload, 'base64url').toString());
        if (
          cursor.context !== context ||
          !id(cursor.id) ||
          !Number.isFinite(Date.parse(cursor.time))
        )
          invalid();
      } catch {
        invalid();
      }
    }
    const compare = (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
    const sorted = items
      .filter(
        (item) =>
          !cursor ||
          (ascending
            ? compare(item, { id: cursor.id, created_at: cursor.time }) > 0
            : compare(item, { id: cursor.id, created_at: cursor.time }) < 0),
      )
      .sort((a, b) => (ascending ? compare(a, b) : compare(b, a)));
    const result = sorted.slice(0, limit);
    let next = null;
    if (sorted.length > limit) {
      const last = result.at(-1);
      const payload = Buffer.from(
        JSON.stringify({ context, id: last.id, time: last.created_at }),
      ).toString('base64url');
      next = `${payload}.${sign(payload)}`;
    }
    send(res, 200, { items: result, next_cursor: next });
  }
  function redact(item, status = item.status) {
    const { contact, ...rest } = item;
    return {
      ...rest,
      status,
      ...(Date.parse(item.created_at) + 30 * day > Date.now() && contact ? { contact } : {}),
    };
  }
  function prune(next) {
    for (const item of next.contactRequests)
      if (Date.parse(item.created_at) + 30 * day <= Date.now()) delete item.contact;
  }
  function ownContact(state, accountId, contactId) {
    const item = state.contactRequests.find(
      (item) =>
        item.id === contactId &&
        state.agents.some(
          (agent) => agent.data.id === item.agent_id && agent.data.account_id === accountId,
        ),
    );
    if (!item) missing();
    return item;
  }
  return async (req, res, url) => {
    const bootstrap = url.pathname === '/api/v1/widget/sessions';
    const messages = url.pathname === '/api/v1/widget/messages';
    const create = /^\/api\/v1\/widget\/conversations\/([^/]+)\/contact-requests$/.exec(
      url.pathname,
    );
    const contacts = /^\/api\/v1\/contact-requests(?:\/([^/]+))?$/.exec(url.pathname);
    if (!bootstrap && !messages && !create && !contacts) return false;
    method(
      req,
      res,
      bootstrap || create
        ? ['POST']
        : messages
          ? ['GET', 'POST']
          : contacts[1]
            ? ['GET', 'PATCH']
            : ['GET'],
    );
    if ((bootstrap || create || req.method !== 'GET' || contacts?.[1]) && url.search) invalid();
    if (bootstrap) {
      if (req.headers.origin !== origin) fail(403, 'forbidden', 'Недопустимый origin');
      const input = await body(req, ['agent_public_id']);
      if (!id(input.agent_public_id)) invalid();
      const agent = getState().agents.find(
        (a) => a.data.public_id === input.agent_public_id && a.data.status === 'published',
      );
      if (!agent) missing();
      // Only explicit published fixtures support bootstrap. Draft saves are never published implicitly.
      if (!['demo-faq', 'demo-faq-2'].includes(agent.data.public_id)) missing();
      const token = randomBytes(32).toString('hex');
      const conversation = randomUUID();
      const expiresAt = new Date(Date.now() + 3600000).toISOString();
      const consentText =
        'Я согласен(на) передать мой email компании „Учебная компания“, чтобы она могла связаться со мной по этому вопросу';
      transaction((next) => {
        next.visitorSessions[hash(token)] = {
          accountId: agent.data.account_id,
          agentId: agent.data.id,
          conversationId: conversation,
          expiresAt,
          consentVersion: 'v1',
          consentText,
        };
      });
      send(res, 201, {
        session_token: token,
        expires_at: expiresAt,
        conversation_id: conversation,
        config_revision: 1,
        widget_config: { ...widgetDefaults(), name: 'Помощник компании', primary_color: '#FF5A36' },
        consent_version: 'v1',
        consent_text: consentText,
      });
      return true;
    }
    if (messages || create) {
      const session = visitor(req);
      if (messages && req.method === 'GET') {
        page(
          res,
          url,
          `visitor:${session.tokenHash}`,
          getState()
            .visitorMessages.filter((item) => item.sessionHash === session.tokenHash)
            .map((item) => item.data),
          true,
        );
        return true;
      }
      const operationKey = key(req);
      if (messages) {
        const input = await body(req, ['conversation_id', 'message', 'stream']);
        if (input.conversation_id !== session.conversationId) missing();
        if (
          typeof input.message !== 'string' ||
          !input.message.isWellFormed() ||
          !input.message.trim() ||
          input.message.includes('\0') ||
          [...input.message].length > 4000 ||
          input.stream !== false
        )
          invalid();
        visitor(req);
        const result = transaction((next) => {
          const replayKey = hash(`visitor-message:${session.tokenHash}:${operationKey}`);
          const fingerprint = hash(
            JSON.stringify({
              conversation_id: input.conversation_id,
              message: input.message,
              stream: false,
            }),
          );
          const old = next.replays[replayKey];
          if (old) {
            if (old.fingerprint !== fingerprint)
              fail(409, 'idempotency_conflict', 'Ключ уже использован');
            return old.value;
          }
          const messageId = randomUUID();
          const answer = 'В базе знаний нет информации по этому вопросу.';
          const value = {
            message_id: messageId,
            conversation_id: session.conversationId,
            status: 'no_answer',
            answer,
            has_answer: false,
            sources: [],
            remaining_requests: 25,
          };
          next.visitorMessages.push({
            sessionHash: session.tokenHash,
            data: {
              id: messageId,
              conversation_id: session.conversationId,
              status: 'no_answer',
              question: input.message,
              answer,
              created_at: new Date().toISOString(),
            },
          });
          next.replays[replayKey] = { fingerprint, value };
          return value;
        });
        send(res, 200, result);
        return true;
      }
      if (create[1] !== session.conversationId) missing();
      const input = await body(req, ['message_id', 'contact', 'consent', 'consent_version']);
      if (
        !id(input.message_id) ||
        !email(input.contact) ||
        input.consent !== true ||
        typeof input.consent_version !== 'string' ||
        !input.consent_version ||
        input.consent_version.length > 80
      )
        invalid();
      if (
        !getState().visitorMessages.some(
          (item) =>
            item.sessionHash === session.tokenHash &&
            item.data.id === input.message_id &&
            item.data.conversation_id === session.conversationId,
        )
      )
        missing();
      visitor(req);
      const result = transaction((next) => {
        prune(next);
        const replayKey = hash(`visitor-contact:${session.tokenHash}:${operationKey}`);
        const fingerprint = hash(
          JSON.stringify({
            message_id: input.message_id,
            contact: input.contact,
            consent: true,
            consent_version: input.consent_version,
          }),
        );
        const old = next.replays[replayKey];
        if (old) {
          if (old.fingerprint !== fingerprint)
            fail(409, 'idempotency_conflict', 'Ключ уже использован');
          return old.value;
        }
        if (input.consent_version !== session.consentVersion)
          fail(422, 'consent_required', 'Текст согласия изменился');
        if (next.contactRequests.some((item) => item.message_id === input.message_id))
          fail(409, 'conflict', 'Заявка на это сообщение уже создана');
        if (
          next.contactRequests.filter(
            (item) =>
              item.conversation_id === session.conversationId &&
              Date.parse(item.created_at) > Date.now() - 3600000,
          ).length >= 3
        )
          fail(429, 'rate_limited', 'Слишком много заявок');
        const item = {
          id: randomUUID(),
          agent_id: session.agentId,
          conversation_id: session.conversationId,
          message_id: input.message_id,
          contact: input.contact,
          consent_version: input.consent_version,
          status: 'new',
          created_at: new Date().toISOString(),
        };
        next.contactRequests.push(item);
        const value = { request_id: item.id, status: 'received' };
        next.replays[replayKey] = { fingerprint, value };
        return value;
      });
      send(res, 201, result);
      return true;
    }
    const identity = cabinet(req, req.method === 'PATCH');
    transaction(prune);
    if (!contacts[1]) {
      const items = getState().contactRequests.filter((item) =>
        getState().agents.some(
          (agent) =>
            agent.data.id === item.agent_id && agent.data.account_id === identity.account_id,
        ),
      );
      page(
        res,
        url,
        `contacts:${identity.account_id}`,
        items.map((item) => redact(item)),
      );
      return true;
    }
    if (req.method === 'GET') {
      send(res, 200, redact(ownContact(getState(), identity.account_id, contacts[1])));
      return true;
    }
    if (!['owner', 'admin'].includes(identity.role)) fail(403, 'forbidden', 'Недостаточно прав');
    const operationKey = key(req);
    const input = await body(req, ['status']);
    if (!['in_progress', 'closed'].includes(input.status)) invalid();
    cabinet(req, true);
    const result = transaction((next) => {
      prune(next);
      const item = ownContact(next, identity.account_id, contacts[1]);
      const replayKey = hash(
        `contact-status:${identity.account_id}:${identity.user_id}:${item.id}:${operationKey}`,
      );
      const fingerprint = hash(input.status);
      const old = next.replays[replayKey];
      if (old) {
        if (old.fingerprint !== fingerprint)
          fail(409, 'idempotency_conflict', 'Ключ уже использован');
        return redact(item, old.value.status);
      }
      if (
        !{ new: ['in_progress', 'closed'], in_progress: ['closed'], closed: [] }[
          item.status
        ].includes(input.status)
      )
        fail(409, 'conflict', 'Недопустимый переход статуса');
      item.status = input.status;
      // Store operation status only; never retain an email copy for replay.
      next.replays[replayKey] = { fingerprint, value: { id: item.id, status: item.status } };
      return redact(item);
    });
    send(res, 200, result);
    return true;
  };
}
