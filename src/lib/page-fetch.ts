import type { PageFetchRequest, PageFetchResult } from './types';

/**
 * Runs inside the site's own tab (MAIN world via chrome.scripting.executeScript),
 * so cookies, localStorage and WAF tokens behave exactly as they do for the
 * site itself. Must stay self-contained: it is serialized and injected, so it
 * cannot close over anything from the service worker's module scope.
 */
export async function pageFetchInPage(req: PageFetchRequest): Promise<PageFetchResult> {
  try {
    const res = await fetch(req.url, {
      method: req.method ?? 'GET',
      headers: req.headers,
      body: req.body,
      credentials: 'include',
    });
    const body = await res.text();
    return { status: res.status, body };
  } catch {
    // Network/CORS failure never reaches a status code; classify() treats status < 0 as unreachable.
    return { status: -1, body: '' };
  }
}

/** Runs inside the site's own tab. Reads one cookie off `document.cookie`. */
export function readCookieInPage(name: string): string | null {
  const match = document.cookie
    .split('; ')
    .find((row) => row.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
}

/** Runs inside the site's own tab. Reads one key off `window.localStorage`. */
export function readLocalStorageInPage(key: string): string | null {
  return window.localStorage.getItem(key);
}
