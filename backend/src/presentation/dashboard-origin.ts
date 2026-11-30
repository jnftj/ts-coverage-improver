const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);

export function dashboardOriginAllowed(
  method: string,
  headers: { host?: string; origin?: string; 'sec-fetch-site'?: string },
  requireBrowserOrigin: boolean,
) {
  const host = headers.host ?? '';
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return false;
  if (safeMethods.has(method)) return true;
  if (headers.origin && headers.origin !== 'http://' + host) return false;
  const site = headers['sec-fetch-site'];
  if (site && site !== 'same-origin') return false;
  return !requireBrowserOrigin || headers.origin === 'http://' + host;
}
