import type { PageFetchResult } from './types';

export type ResponseClass = 'ok' | 'unauthorized' | 'unreachable';

export interface ClassifyResult {
  class: ResponseClass;
  json: unknown | null;
}

/**
 * Only a refusal JSON body, or a 401/403 that parses as JSON, counts as
 * `unauthorized`. A WAF/Cloudflare HTML challenge, a 5xx, a 429, or anything
 * that isn't JSON is `unreachable` — never mistaken for a logout.
 */
export function classify(
  result: PageFetchResult,
  isRefusal: (json: unknown) => boolean,
): ClassifyResult {
  if (result.status < 0 || result.status >= 500 || result.status === 429) {
    return { class: 'unreachable', json: null };
  }

  let json: unknown;
  try {
    json = JSON.parse(result.body);
  } catch {
    return { class: 'unreachable', json: null };
  }

  if (result.status === 401 || result.status === 403) {
    return { class: 'unauthorized', json };
  }

  if (isRefusal(json)) {
    return { class: 'unauthorized', json };
  }

  return { class: 'ok', json };
}
