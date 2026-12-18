export function widgetEmbedCode(publicId: string, origin: string): string {
  return `<script src="${widgetAddress(publicId, origin).origin}/loader.js" data-agent="${publicId}" defer></script>`;
}
function widgetAddress(publicId: string, origin: string): URL {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(publicId)) throw Error('Код подключения пока недоступен.');
  const url = new URL(origin);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  )
    throw Error('Адрес виджета настроен неверно. Обратитесь в поддержку.');
  return url;
}
export function widgetPublicLink(publicId: string, origin: string): string {
  return `${widgetAddress(publicId, origin).origin}/#/widget/${encodeURIComponent(publicId)}`;
}
