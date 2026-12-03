import type { WidgetConfig } from './types';

const prefix = 'faq-widget-preview:';
export function writeWidgetPreview(token: string, agent: string, config: WidgetConfig) {
  localStorage.setItem(
    prefix + token,
    JSON.stringify({ agent, config, expires: Date.now() + 3600000 }),
  );
}
export function readWidgetPreview(token: string, agent: string): WidgetConfig | null {
  try {
    const saved = JSON.parse(localStorage.getItem(prefix + token) || 'null');
    if (
      !saved ||
      saved.agent !== agent ||
      !Number.isFinite(saved.expires) ||
      saved.expires <= Date.now()
    )
      return null;
    const c = saved.config;
    if (
      !c ||
      !['chat', 'help', 'message'].includes(c.icon) ||
      !['round', 'square', 'rounded'].includes(c.shape) ||
      !['left', 'right'].includes(c.position) ||
      typeof c.showLabel !== 'boolean'
    )
      return null;
    return c;
  } catch {
    return null;
  }
}
export const widgetPreviewKey = (token: string) => prefix + token;
