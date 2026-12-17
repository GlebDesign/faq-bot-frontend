/* Standalone loader. Only published appearance is accepted from the isolated iframe. */
(() => {
  const script = document.currentScript;
  if (!(script instanceof HTMLScriptElement)) return;
  const agent = script.dataset.agent;
  if (!agent || !/^[a-zA-Z0-9_-]{1,80}$/.test(agent)) return;
  const widgetOrigin = new URL(script.src).origin;
  function mount() {
    if (document.getElementById('faq-widget-root')) return;
    const root = document.createElement('div');
    root.id = 'faq-widget-root';
    const shadow = root.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent =
      ':host{position:fixed;z-index:2147483000;display:block;color-scheme:light}button{display:flex;align-items:center;justify-content:center;gap:10px;min-width:56px;min-height:56px;max-width:calc(100vw - 24px);padding:16px;border:0;border-radius:40px;background:#ff5a36;color:#fff;font:14px system-ui,sans-serif;cursor:pointer;box-shadow:0 4px 20px #0002;transition:filter .15s,transform .15s}button:hover{filter:brightness(.94)}button:active{transform:scale(.97)}button:focus-visible{outline:3px solid #111;outline-offset:3px}button[hidden],iframe[hidden]{display:none}button span{overflow-wrap:anywhere}svg{width:22px;height:22px;flex-shrink:0}iframe{display:block;width:min(390px,calc(100vw - 2 * var(--faq-frame-x)));height:min(570px,calc(100dvh - 2 * var(--faq-frame-y)));border:0;border-radius:20px;box-shadow:0 8px 40px #0002;background:white}@media(prefers-reduced-motion:reduce){button{transition:none}}';
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', 'Открыть FAQ-бот');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', 'faq-widget-frame');
    const iframe = document.createElement('iframe');
    iframe.id = 'faq-widget-frame';
    iframe.title = 'FAQ-бот';
    iframe.hidden = true;
    iframe.setAttribute('sandbox', 'allow-scripts allow-forms allow-same-origin');
    iframe.referrerPolicy = 'strict-origin';
    iframe.src = `${widgetOrigin}/?embed=1&parentOrigin=${encodeURIComponent(location.origin)}#/widget/${encodeURIComponent(agent)}`;
    let appearance = { position: 'bottom_right', offset_x: 24, offset_y: 24 };
    let opened = false;
    function position() {
      const x = Math.min(appearance.offset_x, Math.max(0, (innerWidth - (opened ? 390 : 56)) / 2));
      const y = Math.min(appearance.offset_y, Math.max(0, (innerHeight - (opened ? 570 : 56)) / 2));
      root.style.right = appearance.position === 'bottom_right' ? `${x}px` : 'auto';
      root.style.left = appearance.position === 'bottom_left' ? `${x}px` : 'auto';
      root.style.bottom = `${y}px`;
      button.style.maxWidth = `calc(100vw - ${2 * x}px)`;
      root.style.setProperty('--faq-frame-x', `${x}px`);
      root.style.setProperty('--faq-frame-y', `${y}px`);
    }
    function icon(name) {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      for (const [key, value] of Object.entries({
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '2',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true',
      }))
        svg.setAttribute(key, value);
      const paths =
        name === 'help'
          ? [
              'M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3',
              'M12 17h.01',
              'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
            ]
          : name === 'message'
            ? [
                'M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5Z',
              ]
            : ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z'];
      for (const d of paths) {
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('d', d);
        svg.append(path);
      }
      return svg;
    }
    function apply(config) {
      const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
      if (
        !config ||
        config.schema_version !== 1 ||
        !['bottom_left', 'bottom_right'].includes(config.position) ||
        !integer(config.offset_x, 0, 64) ||
        !integer(config.offset_y, 0, 64) ||
        !integer(config.font_size, 12, 24) ||
        !['system', 'Arial', 'Verdana'].includes(config.font_family) ||
        !['circle', 'rounded', 'square'].includes(config.button_shape) ||
        !['chat', 'help', 'message'].includes(config.icon_id) ||
        !/^#[0-9a-f]{6}$/i.test(config.primary_color) ||
        typeof config.button_label !== 'string' ||
        !config.button_label.trim() ||
        [...config.button_label].length > 40
      )
        return;
      appearance = config;
      const label = document.createElement('span');
      label.textContent = config.button_label;
      button.replaceChildren(label, icon(config.icon_id));
      button.dataset.icon = config.icon_id;
      button.style.background = config.primary_color;
      button.style.fontFamily =
        config.font_family === 'system' ? 'system-ui, sans-serif' : config.font_family;
      button.style.fontSize = `${config.font_size}px`;
      button.style.borderRadius =
        config.button_shape === 'circle'
          ? '40px'
          : config.button_shape === 'rounded'
            ? '16px'
            : '0';
      position();
    }
    function close() {
      opened = false;
      iframe.hidden = true;
      button.hidden = false;
      button.setAttribute('aria-expanded', 'false');
      position();
      button.focus({ preventScroll: true });
    }
    button.append(icon('chat'));
    button.addEventListener('click', () => {
      opened = true;
      iframe.hidden = false;
      button.hidden = true;
      button.setAttribute('aria-expanded', 'true');
      position();
      iframe.focus({ preventScroll: true });
    });
    window.addEventListener('message', (event) => {
      if (
        event.origin !== widgetOrigin ||
        event.source !== iframe.contentWindow ||
        !event.data ||
        event.data.agent !== agent
      )
        return;
      if (event.data.type === 'faq:ready') apply(event.data.config);
      if (event.data.type === 'faq:close') close();
    });
    window.addEventListener('keydown', (event) => {
      if (opened && event.key === 'Escape') close();
    });
    window.addEventListener('resize', position);
    position();
    shadow.append(style, button, iframe);
    document.body.append(root);
  }
  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount, { once: true });
})();
