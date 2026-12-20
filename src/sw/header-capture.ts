import type { Adapter, PlatformId } from '../lib/types';

const captured: Partial<Record<PlatformId, Record<string, string>>> = {};

/**
 * Observe-only capture of headers a site invents for its own requests
 * (Blinkit's auth_key/device_id, Zepto's app_version, …). Adapters that
 * don't declare `captureHeaders` are untouched by this listener.
 */
export function setupHeaderCapture(adapters: Adapter[]): void {
  const watched = adapters.filter((a) => a.captureHeaders);
  if (watched.length === 0) return;

  chrome.webRequest.onSendHeaders.addListener(
    (details) => {
      for (const adapter of watched) {
        const cfg = adapter.captureHeaders;
        if (!cfg || !details.url.startsWith(cfg.urlPrefix)) continue;
        const bucket = (captured[adapter.id] ??= {});
        for (const header of details.requestHeaders ?? []) {
          if (cfg.names.includes(header.name) && header.value) {
            bucket[header.name] = header.value;
          }
        }
      }
    },
    { urls: watched.map((a) => `${a.captureHeaders!.urlPrefix}*`) },
    ['requestHeaders', 'extraHeaders'],
  );
}

export function getCapturedHeaders(platform: PlatformId): Record<string, string> {
  return captured[platform] ?? {};
}

export function hasCapturedHeaders(platform: PlatformId): boolean {
  return Object.keys(captured[platform] ?? {}).length > 0;
}
