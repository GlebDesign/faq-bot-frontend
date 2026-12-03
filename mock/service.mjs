import { createHmac, randomBytes, randomUUID, scryptSync } from 'node:crypto';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const categories = ['technical', 'integration', 'partner', 'client_hosted', 'other'];
const statuses = ['open', 'in_progress', 'resolved', 'closed'];
const timestamp = () => new Date().toISOString();
export function upgradeServiceState(state) {
  state.supportTickets ??= [];
  state.auditEvents ??= [];
  const owner = state.users.find((u) => u.email === 'demo@example.com');
  if (!state.users.some((u) => u.email === 'auditor@example.com')) {
    const salt = randomBytes(32).toString('hex');
    state.users.push({
      id: randomUUID(),
      accountId: owner?.accountId || randomUUID(),
      email: 'auditor@example.com',
      role: 'admin',
      auditRead: true,
      salt,
      passwordHash: scryptSync('demopassword', salt, 32).toString('hex'),
    });
  }
  // Platform permissions are independent of tenant roles, as in Go.
  const operator = state.users.find((u) => u.email === 'operator@example.com');
  if (operator) operator.platformSupportManage = true;
}
export function recordAudit(
  state,
  identity,
  action,
  resourceType,
  resourceId,
  outcome = 'success',
  accountId = identity.account_id,
) {
  state.auditEvents.push({
    outcome,
    data: {
      id: randomUUID(),
      account_id: accountId,
      actor_id: identity.user_id,
      action,
      resource_type: resourceType,
      resource_id: resourceId,
      request_id: randomUUID(),
      created_at: timestamp(),
    },
  });
}
export function createServiceHandler({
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
  const forbidden = () => fail(403, 'forbidden', 'Недостаточно прав');
  const scope = (req, mutation) => {
    checkOrigin(req);
    const session = sessionFor(req);
    if (!session?.identity) fail(401, 'unauthorized', 'Вход не выполнен');
    if (mutation) checkCSRF(req, session);
    return session.identity;
  };
  const sign = (value) =>
    createHmac('sha256', getState().cursorKey).update(value).digest('base64url');
  const cursorEncode = (context, item) => {
    const body = Buffer.from(
      JSON.stringify({ context, id: item.id, time: item.created_at }),
    ).toString('base64url');
    return `${body}.${sign(body)}`;
  };
  const cursorDecode = (raw, context) => {
    try {
      const [body, signature, extra] = raw.split('.');
      if (extra || signature !== sign(body)) invalid();
      const result = JSON.parse(Buffer.from(body, 'base64url').toString());
      if (
        result.context !== context ||
        !uuid.test(result.id) ||
        !Number.isFinite(Date.parse(result.time))
      )
        invalid();
      return result;
    } catch {
      invalid();
    }
  };
  function page(res, url, identity, resource, items, filters = {}) {
    const limitRaw = url.searchParams.get('limit') ?? '20';
    const limit = /^\d+$/.test(limitRaw) ? Number(limitRaw) : NaN;
    if (limit < 1 || limit > 100 || !Number.isInteger(limit)) invalid();
    const context = JSON.stringify([identity.account_id, resource, filters]);
    const raw = url.searchParams.get('cursor');
    if (raw !== null && (!raw || raw.length > 4096)) invalid();
    const after = raw ? cursorDecode(raw, context) : null;
    const sorted = items
      .filter(
        (item) =>
          !after ||
          item.created_at < after.time ||
          (item.created_at === after.time && item.id < after.id),
      )
      .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
    const result = sorted.slice(0, limit);
    send(res, 200, {
      items: result,
      next_cursor: sorted.length > limit ? cursorEncode(context, result.at(-1)) : null,
    });
  }
  async function body(req, fields) {
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
      invalid();
    let input;
    try {
      input = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(await readBody(req, 65536)),
      );
    } catch {
      invalid();
    }
    if (
      !input ||
      Array.isArray(input) ||
      Object.keys(input).length !== fields.length ||
      fields.some((field) => !Object.hasOwn(input, field))
    )
      invalid();
    return input;
  }
  function replay(next, identity, path, key, input, create) {
    const cacheKey = hash(
      JSON.stringify(['service', identity.account_id, identity.user_id, path, key]),
    );
    const fingerprint = hash(JSON.stringify(input));
    const saved = next.replays[cacheKey];
    if (saved) {
      if (saved.fingerprint !== fingerprint)
        fail(409, 'idempotency_conflict', 'Ключ уже использован');
      return structuredClone(saved.value);
    }
    const value = create();
    next.replays[cacheKey] = { fingerprint, value: structuredClone(value) };
    return value;
  }
  return async (req, res, url) => {
    const support = /^\/api\/v1\/support\/tickets(?:\/([^/]+))?$/.exec(url.pathname);
    const platform = /^\/api\/v1\/platform\/support\/tickets\/([^/]+)$/.exec(url.pathname);
    const audit = /^\/api\/v1\/audit-events(?:\/([^/]+))?$/.exec(url.pathname);
    if (!support && !platform && !audit) return false;
    method(
      req,
      res,
      audit ? ['GET'] : platform ? ['PATCH'] : support[1] ? ['GET'] : ['GET', 'POST'],
    );
    const mutation = req.method !== 'GET';
    const identity = scope(req, mutation);
    const id = (support || platform || audit)[1];
    if (id && !uuid.test(id)) missing();
    const allowed =
      audit && !id
        ? ['limit', 'cursor', 'from', 'to', 'actor', 'action', 'outcome', 'entity']
        : support && !id && !mutation
          ? ['limit', 'cursor']
          : [];
    for (const key of url.searchParams.keys())
      if (!allowed.includes(key) || url.searchParams.getAll(key).length !== 1) invalid();
    if (audit) {
      if (!(identity.role === 'owner' || (identity.role === 'admin' && identity.audit_read)))
        forbidden();
      const entries = getState().auditEvents.filter(
        (item) => item.data.account_id === identity.account_id,
      );
      if (id) {
        const item = entries.find((item) => item.data.id === id);
        if (!item) missing();
        send(res, 200, item.data);
        return true;
      }
      const filters = {};
      for (const key of ['from', 'to', 'actor', 'action', 'outcome', 'entity'])
        if (url.searchParams.has(key)) filters[key] = url.searchParams.get(key);
      for (const key of ['from', 'to'])
        if (
          filters[key] !== undefined &&
          (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(
            filters[key],
          ) ||
            !Number.isFinite(Date.parse(filters[key])))
        )
          invalid();
      if (filters.from && filters.to && Date.parse(filters.from) >= Date.parse(filters.to))
        invalid();
      if (
        filters.actor !== undefined &&
        !uuid.test(filters.actor) &&
        !['go-api', 'ai-worker', 'auth-gateway', 'infra'].includes(filters.actor)
      )
        invalid();
      if (filters.entity !== undefined && !uuid.test(filters.entity)) invalid();
      if (
        filters.action !== undefined &&
        (!/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/.test(filters.action) || filters.action.length > 120)
      )
        invalid();
      if (
        filters.outcome !== undefined &&
        !['success', 'denied', 'failure', 'pending'].includes(filters.outcome)
      )
        invalid();
      const matched = entries.filter(
        ({ data, outcome }) =>
          (!filters.from || Date.parse(data.created_at) >= Date.parse(filters.from)) &&
          (!filters.to || Date.parse(data.created_at) < Date.parse(filters.to)) &&
          (!filters.actor || data.actor_id === filters.actor) &&
          (!filters.entity || data.resource_id === filters.entity) &&
          (!filters.action || data.action === filters.action) &&
          (!filters.outcome || outcome === filters.outcome),
      );
      page(
        res,
        url,
        identity,
        'audit',
        matched.map((item) => item.data),
        filters,
      );
      return true;
    }
    const owned = () => {
      const item = getState().supportTickets.find(
        (item) => item.data.id === id && item.accountId === identity.account_id,
      );
      if (!item) missing();
      return item.data;
    };
    if (!mutation) {
      if (id) send(res, 200, owned());
      else
        page(
          res,
          url,
          identity,
          'support',
          getState()
            .supportTickets.filter((item) => item.accountId === identity.account_id)
            .map((item) => item.data),
        );
      return true;
    }
    if (platform && !getState().users.find((u) => u.id === identity.user_id)?.platformSupportManage)
      forbidden();
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(key)) invalid();
    const input = await body(req, platform ? ['status'] : ['category', 'agent_id', 'description']);
    if (platform) {
      if (!statuses.includes(input.status)) invalid();
    } else if (
      !categories.includes(input.category) ||
      (input.agent_id !== null && !uuid.test(input.agent_id)) ||
      typeof input.description !== 'string' ||
      !input.description.isWellFormed() ||
      input.description.includes('\0') ||
      [...input.description].length < 1 ||
      [...input.description].length > 5000
    )
      invalid();
    const normalized = platform
      ? { status: input.status }
      : { category: input.category, agent_id: input.agent_id, description: input.description };
    scope(req, true);
    const result = transaction((next) =>
      replay(next, identity, url.pathname, key, normalized, () => {
        const at = timestamp();
        if (platform) {
          const ticket = next.supportTickets.find((item) => item.data.id === id);
          if (!ticket) missing();
          if (
            !{
              open: ['in_progress'],
              in_progress: ['resolved'],
              resolved: ['in_progress', 'closed'],
              closed: [],
            }[ticket.data.status].includes(input.status)
          )
            fail(409, 'state_conflict', 'Недопустимый переход статуса');
          ticket.data.status = input.status;
          ticket.data.history.push({ status: input.status, changed_at: at });
          recordAudit(
            next,
            identity,
            'support.ticket_status_changed',
            'support_ticket',
            id,
            'success',
            ticket.accountId,
          );
          return ticket.data;
        }
        if (input.agent_id) findAgent(next, identity.account_id, input.agent_id);
        const data = {
          id: randomUUID(),
          ...normalized,
          status: 'open',
          history: [{ status: 'open', changed_at: at }],
          attachment_ids: [],
          created_at: at,
        };
        next.supportTickets.push({ accountId: identity.account_id, data });
        recordAudit(next, identity, 'support.ticket_created', 'support_ticket', data.id);
        return data;
      }),
    );
    send(res, platform ? 200 : 201, result);
    return true;
  };
}
