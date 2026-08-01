export function useApi() {
  const api = window.api;
  if (!api) console.warn('window.api not available — running in pure browser?');
  return { api, hasApi: !!api };
}
