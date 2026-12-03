import { ApiError, httpResponse } from '../api';
import { getCSRF } from '../auth/api';
import type { WidgetConfig } from '../types';

// REST draft.4, backend dev c4d5bb805500d5816d97a3ffab156533d45fa638.
export type WidgetDraft = {
  schema_version: 1;
  name: string;
  avatar_asset_id: string | null;
  greeting: string;
  primary_color: string;
  background_color: string;
  message_color: string;
  text_color: string;
  font_family: 'system' | 'Arial' | 'Verdana';
  font_size: number;
  radius: number;
  button_shape: 'circle' | 'rounded' | 'square';
  position: 'bottom_left' | 'bottom_right';
  offset_x: number;
  offset_y: number;
  icon_id: 'chat' | 'help' | 'message';
  placeholder: string;
  button_label: string;
};
export type WidgetSettings = {
  config_revision: number;
  published_config_revision: number;
  draft: WidgetDraft;
};
export type VersionedWidget = WidgetSettings & { etag: string };
const text = (value: unknown, limit: number) =>
  typeof value === 'string' &&
  !/[\uD800-\uDFFF]/u.test(value) &&
  !!value.trim() &&
  !value.includes('\0') &&
  [...value].length <= limit;
const integer = (value: unknown, min: number, max: number) =>
  Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;
export function validWidgetDraft(value: WidgetDraft): boolean {
  return (
    !!value &&
    value.schema_version === 1 &&
    text(value.name, 100) &&
    text(value.greeting, 500) &&
    text(value.placeholder, 100) &&
    text(value.button_label, 40) &&
    (value.avatar_asset_id === null ||
      (typeof value.avatar_asset_id === 'string' &&
        /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value.avatar_asset_id))) &&
    [value.primary_color, value.background_color, value.message_color, value.text_color].every(
      (color) => typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color),
    ) &&
    ['system', 'Arial', 'Verdana'].includes(value.font_family) &&
    integer(value.font_size, 12, 24) &&
    integer(value.radius, 0, 32) &&
    ['circle', 'rounded', 'square'].includes(value.button_shape) &&
    ['bottom_left', 'bottom_right'].includes(value.position) &&
    integer(value.offset_x, 0, 64) &&
    integer(value.offset_y, 0, 64) &&
    ['chat', 'help', 'message'].includes(value.icon_id)
  );
}
function validate(data: WidgetSettings, headers: Headers): VersionedWidget {
  const etag = headers.get('ETag');
  if (
    !data ||
    !integer(data.config_revision, 1, Number.MAX_SAFE_INTEGER) ||
    !integer(data.published_config_revision, 0, Number.MAX_SAFE_INTEGER) ||
    !validWidgetDraft(data.draft) ||
    etag !== `"${data.config_revision}"`
  )
    throw new ApiError(502, 'Сервер вернул некорректные настройки виджета. Повторите загрузку.');
  return { ...data, etag };
}
export function widgetFromSettings(settings: WidgetSettings): WidgetConfig {
  const c = settings.draft;
  return {
    name: c.name,
    avatar: '',
    avatarAssetId: c.avatar_asset_id,
    greeting: c.greeting,
    color: c.primary_color,
    background: c.background_color,
    messageColor: c.message_color,
    textColor: c.text_color,
    font: c.font_family,
    fontSize: c.font_size,
    radius: c.radius,
    shape: c.button_shape === 'circle' ? 'round' : c.button_shape,
    position: c.position === 'bottom_left' ? 'left' : 'right',
    offset: c.offset_x,
    offsetY: c.offset_y,
    icon: c.icon_id,
    placeholder: c.placeholder,
    buttonLabel: c.button_label,
    showLabel: true,
    published: settings.published_config_revision > 0,
  };
}
export function widgetToDraft(c: WidgetConfig): WidgetDraft {
  const draft: WidgetDraft = {
    schema_version: 1,
    name: c.name,
    avatar_asset_id: c.avatarAssetId ?? null,
    greeting: c.greeting,
    primary_color: c.color,
    background_color: c.background,
    message_color: c.messageColor,
    text_color: c.textColor,
    font_family: c.font as WidgetDraft['font_family'],
    font_size: c.fontSize ?? 16,
    radius: c.radius,
    button_shape: (c.shape === 'round' ? 'circle' : c.shape) as WidgetDraft['button_shape'],
    position: c.position === 'left' ? 'bottom_left' : 'bottom_right',
    offset_x: c.offset,
    offset_y: c.offsetY ?? c.offset,
    icon_id: c.icon as WidgetDraft['icon_id'],
    placeholder: c.placeholder,
    button_label: c.buttonLabel ?? 'Открыть чат',
  };
  if (!validWidgetDraft(draft))
    throw new ApiError(400, 'Проверьте заполнение полей и допустимые значения настроек.');
  return draft;
}
export const widgetApi = {
  async get(id: string, signal?: AbortSignal) {
    const { data, headers } = await httpResponse<WidgetSettings>(
      `/v1/agents/${encodeURIComponent(id)}/widget-settings`,
      { signal },
    );
    return validate(data, headers);
  },
  async mutate(
    id: string,
    operation: 'save' | 'reset',
    etag: string,
    key: string,
    draft?: WidgetDraft,
  ) {
    if (
      !/^"[1-9]\d*"$/.test(etag) ||
      (operation === 'save' && (!draft || !validWidgetDraft(draft)))
    )
      throw new ApiError(400, 'Проверьте настройки перед сохранением.');
    const csrf = await getCSRF();
    const { data, headers } = await httpResponse<WidgetSettings>(
      `/v1/agents/${encodeURIComponent(id)}/widget-settings${operation === 'reset' ? '/reset' : ''}`,
      {
        method: operation === 'reset' ? 'POST' : 'PATCH',
        headers: { 'X-CSRF-Token': csrf, 'Idempotency-Key': key, 'If-Match': etag },
        ...(operation === 'save' ? { body: JSON.stringify(draft) } : {}),
      },
    );
    validate(data, headers);
    // Replayed mutations can return a historical revision. Always show the current draft.
    return this.get(id);
  },
};
