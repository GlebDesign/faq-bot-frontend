// Keep presentation-only screens out of the cabinet backed by Go.
export const isLiveCabinet =
  import.meta.env.VITE_AUTH_MODE !== 'mock' &&
  import.meta.env.VITE_AGENTS_MODE !== 'mock' &&
  import.meta.env.VITE_MOCK_API !== 'true';
