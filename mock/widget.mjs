import { recordAudit } from './service.mjs';

// Mirrors implemented WidgetConfig v1 from backend dev c4d5bb8.
export const widgetDefaults = () => ({
  schema_version: 1,
  name: 'Помощник',
  avatar_asset_id: null,
  greeting: 'Чем помочь?',
  primary_color: '#2563EB',
  background_color: '#FFFFFF',
  message_color: '#EFF6FF',
  text_color: '#111827',
  font_family: 'system',
  font_size: 16,
  radius: 16,
  button_shape: 'circle',
  position: 'bottom_right',
  offset_x: 24,
  offset_y: 24,
  icon_id: 'chat',
  placeholder: 'Введите вопрос',
  button_label: 'Открыть чат',
});
const text = (value, limit) =>
  typeof value === 'string' &&
  value.isWellFormed() &&
  !!value.trim() &&
  !value.includes('\0') &&
  [...value].length <= limit;
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
function valid(c) {
  return (
    c &&
    !Array.isArray(c) &&
    Object.keys(c).length === Object.keys(widgetDefaults()).length &&
    Object.keys(widgetDefaults()).every((key) => Object.hasOwn(c, key)) &&
    c.schema_version === 1 &&
    text(c.name, 100) &&
    text(c.greeting, 500) &&
    text(c.placeholder, 100) &&
    text(c.button_label, 40) &&
    (c.avatar_asset_id === null ||
      (typeof c.avatar_asset_id === 'string' &&
        /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(c.avatar_asset_id))) &&
    [c.primary_color, c.background_color, c.message_color, c.text_color].every(
      (value) => typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value),
    ) &&
    ['system', 'Arial', 'Verdana'].includes(c.font_family) &&
    integer(c.font_size, 12, 24) &&
    integer(c.radius, 0, 32) &&
    ['circle', 'rounded', 'square'].includes(c.button_shape) &&
    ['bottom_left', 'bottom_right'].includes(c.position) &&
    integer(c.offset_x, 0, 64) &&
    integer(c.offset_y, 0, 64) &&
    ['chat', 'help', 'message'].includes(c.icon_id)
  );
}
export function createWidgetHandler({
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
  const invalid = () => fail(400, 'invalid_request', 'Некорректные настройки виджета');
  const scope = (req, mutation) => {
    checkOrigin(req);
    const session = sessionFor(req);
    if (!session?.identity) fail(401, 'unauthorized', 'Вход не выполнен');
    if (!['owner', 'admin'].includes(session.identity.role))
      fail(403, 'forbidden', 'Недостаточно прав');
    if (mutation) checkCSRF(req, session);
    return session.identity;
  };
  const settings = (state, agent) => ({
    config_revision: agent.config_revision,
    published_config_revision: agent.published_config_revision,
    draft: state.widgetConfigs[agent.id] ?? widgetDefaults(),
  });
  return async (req, res, url) => {
    const route = /^\/api\/v1\/agents\/([^/]+)\/widget-settings(\/reset)?$/.exec(url.pathname);
    if (!route) return false;
    const id = route[1],
      reset = !!route[2],
      mutation = req.method !== 'GET';
    method(req, res, reset ? ['POST'] : ['GET', 'PATCH']);
    const identity = scope(req, mutation);
    if (url.search) invalid();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))
      fail(404, 'not_found', 'Ресурс не найден');
    let result;
    if (!mutation)
      result = settings(getState(), findAgent(getState(), identity.account_id, id).data);
    else {
      const key = req.headers['idempotency-key'];
      const match = /^"([1-9]\d*)"$/.exec(req.headers['if-match'] || '');
      if (
        typeof key !== 'string' ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(key) ||
        !match ||
        !Number.isSafeInteger(Number(match[1]))
      )
        invalid();
      const revision = Number(match[1]);
      let draft;
      if (reset) {
        await readBody(req, 0);
        draft = widgetDefaults();
      } else {
        if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
          invalid();
        let input;
        try {
          input = JSON.parse(
            new TextDecoder('utf-8', { fatal: true }).decode(await readBody(req, 16384)),
          );
        } catch {
          invalid();
        }
        if (!valid(input)) invalid();
        draft = Object.fromEntries(Object.keys(widgetDefaults()).map((key) => [key, input[key]]));
      }
      scope(req, true);
      result = transaction((next) => {
        const replayKey = hash(
          JSON.stringify(['widget-settings', identity.account_id, identity.user_id, id, key]),
        );
        const fingerprint = hash(
          JSON.stringify({ operation: reset ? 'reset' : 'patch', revision, draft }),
        );
        const previous = next.replays[replayKey];
        if (previous) {
          if (previous.fingerprint !== fingerprint)
            fail(409, 'idempotency_conflict', 'Ключ операции уже использован');
          return previous.value;
        }
        const agent = findAgent(next, identity.account_id, id).data;
        if (agent.config_revision !== revision)
          fail(412, 'revision_conflict', 'Версия настроек изменилась');
        const current = settings(next, agent).draft;
        if (JSON.stringify(current) !== JSON.stringify(draft)) {
          next.widgetConfigs[id] = draft;
          agent.config_revision++;
        }
        const value = structuredClone(settings(next, agent));
        recordAudit(next, identity, 'widget.settings_updated', 'widget', id);
        next.replays[replayKey] = { fingerprint, value };
        return value;
      });
    }
    res.setHeader('ETag', `"${result.config_revision}"`);
    send(res, 200, result);
    return true;
  };
}
