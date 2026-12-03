import type { CSSProperties } from 'react';
import { CircleHelp, MessageCircle, MessageSquare } from 'lucide-react';
import type { WidgetConfig } from '../types';

export function WidgetLauncher({
  config,
  floating = false,
  onClick,
}: {
  config: WidgetConfig;
  floating?: boolean;
  onClick?: () => void;
}) {
  const Icon =
    config.icon === 'help' ? CircleHelp : config.icon === 'message' ? MessageCircle : MessageSquare;
  const props = {
    className: `widget__launch${floating ? ' widget__launch--floating' : ''}`,
    'data-icon': config.icon,
    'aria-label': 'Открыть чат',
    style: {
      background: config.color,
      fontFamily: config.font === 'system' ? 'system-ui, sans-serif' : config.font,
      fontSize: config.fontSize,
      borderRadius: config.shape === 'round' ? 40 : config.shape === 'rounded' ? 16 : 0,
      ...(floating
        ? {
            [config.position === 'right' ? 'right' : 'left']: config.offset,
            bottom: config.offsetY ?? config.offset,
            maxWidth: `calc(100vw - ${2 * config.offset}px)`,
          }
        : {}),
    } as CSSProperties,
  };
  const content = (
    <>
      {config.showLabel && <span>{config.buttonLabel ?? 'Задать вопрос'}</span>}
      <Icon size={22} aria-hidden="true" />
    </>
  );
  return onClick ? (
    <button {...props} type="button" onClick={onClick}>
      {content}
    </button>
  ) : (
    <span {...props} role="img">
      {content}
    </span>
  );
}
