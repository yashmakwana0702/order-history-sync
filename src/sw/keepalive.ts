const CHUNK_MS = 20000;

/**
 * A service worker with no pending event can be killed after ~30s idle.
 * For waits longer than that, touch chrome.storage every 20s to keep it alive.
 */
export async function keepAliveSleep(ms: number): Promise<void> {
  let remaining = ms;
  while (remaining > CHUNK_MS) {
    await new Promise<void>((resolve) => setTimeout(resolve, CHUNK_MS));
    await chrome.storage.local.get('__keepalive__');
    remaining -= CHUNK_MS;
  }
  if (remaining > 0) {
    await new Promise<void>((resolve) => setTimeout(resolve, remaining));
  }
}
