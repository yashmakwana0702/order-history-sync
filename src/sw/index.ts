import { classify } from '../lib/classify';
import { syncStore } from '../lib/db';
import type { PlatformId, SyncMode } from '../lib/types';
import { adapters, getAdapter } from '../platforms/registry';
import { refusalPredicates } from '../platforms/refusal';
import { getCapturedHeaders, hasCapturedHeaders, setupHeaderCapture } from './header-capture';
import { keepAliveSleep } from './keepalive';
import { persistSyncState, requestPause, resumeSync, runSync } from './orchestrator';
import {
  closeTabIfOwned,
  execPageFetch,
  execReadCookie,
  execReadLocalStorage,
  findOrOpenTab,
  reloadTab,
  waitForTabReady,
} from './tabs';

const TAB_READY_TIMEOUT_MS = 20000;

setupHeaderCapture(adapters);

// The service worker can be killed mid-run (browser restart, eviction). Any
// SyncState left 'running' from a prior worker instance is stale on restart;
// the user resumes it explicitly rather than it silently looking still active.
void (async () => {
  for (const state of await syncStore.getAll()) {
    if (state.status === 'running') {
      await persistSyncState({ ...state, status: 'paused' });
    }
  }
})();

export type ProbeStatus = 'signed_in' | 'not_signed_in' | 'unreachable';

export interface ProbeResult {
  platform: PlatformId;
  status: ProbeStatus;
}

/** One cheap list-page call, just to classify signed-in state. Never starts a full sync. */
async function probePlatform(platformId: PlatformId): Promise<ProbeResult> {
  const adapter = getAdapter(platformId);
  if (!adapter) return { platform: platformId, status: 'unreachable' };

  const handle = await findOrOpenTab(adapter.tabMatch);
  await waitForTabReady(handle.tabId, adapter.origin);
  try {
    const probeCtx = {
      pageFetch: async (req: Parameters<typeof execPageFetch>[1]) => {
        const result = await execPageFetch(handle.tabId, req);
        const classified = classify(result, refusalPredicates[platformId]);
        if (classified.class === 'unauthorized') throw new ProbeOutcome('not_signed_in');
        if (classified.class === 'unreachable') throw new ProbeOutcome('unreachable');
        return result;
      },
      readCookie: (name: string) => execReadCookie(handle.tabId, name),
      readLocalStorage: (key: string) => execReadLocalStorage(handle.tabId, key),
      reloadTab: async () => {
        await reloadTab(handle.tabId);
        await waitForTabReady(handle.tabId, adapter.origin, TAB_READY_TIMEOUT_MS);
        if (adapter.captureHeaders) {
          const deadline = Date.now() + TAB_READY_TIMEOUT_MS;
          while (!hasCapturedHeaders(platformId) && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 500));
          }
        }
      },
      get headers() {
        return getCapturedHeaders(platformId);
      },
      sleep: keepAliveSleep,
      log: () => {},
    };
    await adapter.listPage(probeCtx, null);
    return { platform: platformId, status: 'signed_in' };
  } catch (err) {
    if (err instanceof ProbeOutcome) return { platform: platformId, status: err.status };
    return { platform: platformId, status: 'unreachable' };
  } finally {
    await closeTabIfOwned(handle);
  }
}

class ProbeOutcome {
  constructor(public readonly status: ProbeStatus) {}
}

type Message =
  | { type: 'probe'; platform: PlatformId }
  | { type: 'probeAll' }
  | { type: 'sync'; platform: PlatformId; mode: SyncMode }
  | { type: 'syncAll'; mode: SyncMode }
  | { type: 'resume'; platform: PlatformId }
  | { type: 'pause'; platform: PlatformId }
  | { type: 'getSyncStates' };

chrome.runtime.onMessage.addListener((message: Message, _sender, sendResponse) => {
  (async () => {
    switch (message.type) {
      case 'probe': {
        sendResponse(await probePlatform(message.platform));
        break;
      }
      case 'probeAll': {
        const results = [];
        for (const adapter of adapters) {
          results.push(await probePlatform(adapter.id));
        }
        sendResponse(results);
        break;
      }
      case 'sync': {
        const adapter = getAdapter(message.platform);
        if (!adapter) {
          sendResponse({ status: 'error', ordersSeen: 0 });
          break;
        }
        sendResponse(await runSync(adapter, message.mode));
        break;
      }
      case 'syncAll': {
        const results = [];
        for (const adapter of adapters) {
          results.push({ platform: adapter.id, result: await runSync(adapter, message.mode) });
        }
        sendResponse(results);
        break;
      }
      case 'resume': {
        const adapter = getAdapter(message.platform);
        if (!adapter) {
          sendResponse({ status: 'error', ordersSeen: 0 });
          break;
        }
        sendResponse(await resumeSync(adapter));
        break;
      }
      case 'pause': {
        requestPause(message.platform);
        sendResponse({ ok: true });
        break;
      }
      case 'getSyncStates': {
        sendResponse(await syncStore.getAll());
        break;
      }
    }
  })();
  return true; // keep the message channel open for the async response
});
