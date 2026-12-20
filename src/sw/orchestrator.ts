import { onUnmatchedLabels } from '../lib/bill-lines';
import { classify } from '../lib/classify';
import { rawStore, syncStore } from '../lib/db';
import { PlatformCallError } from '../lib/errors';
import type {
  Adapter,
  AdapterContext,
  FailureClass,
  PageFetchRequest,
  PlatformId,
  RawOrder,
  Stub,
  SyncMode,
  SyncState,
} from '../lib/types';
import { refusalPredicates } from '../platforms/refusal';
import { getCapturedHeaders, hasCapturedHeaders } from './header-capture';
import { keepAliveSleep } from './keepalive';
import {
  closeTabIfOwned,
  execPageFetch,
  execReadCookie,
  execReadLocalStorage,
  findOrOpenTab,
  reloadTab,
  waitForTabReady,
  type TabHandle,
} from './tabs';

const PACE_MS = 1200;
const MAX_PAGES_SAFETY_STOP = 2000;
const BACKOFF_STEPS_MS = [5000, 15000, 45000];
const TAB_READY_TIMEOUT_MS = 20000;

export type SyncResultStatus = 'idle' | 'not_signed_in' | 'paused' | 'error' | 'busy';

export interface SyncRunResult {
  status: SyncResultStatus;
  ordersSeen: number;
}

/**
 * Mirrors SyncState into chrome.storage.local (alongside the IndexedDB copy
 * that stays the source of truth) purely so the popup can subscribe to
 * chrome.storage.onChanged for live progress, without polling.
 */
export async function persistSyncState(state: SyncState): Promise<void> {
  await syncStore.put(state);
  await chrome.storage.local.set({ [`syncState:${state.platform}`]: state });
}

const pauseRequested = new Set<PlatformId>();

/** Called from the popup's Pause button; checked between pages, never mid-page. */
export function requestPause(platformId: PlatformId): void {
  pauseRequested.add(platformId);
}

/** Re-derives unmatchedLabels across every stored order for the platform (normalize() is pure/no I/O). */
async function collectUnmatchedLabels(adapter: Adapter): Promise<string[]> {
  const labels = new Set<string>();
  onUnmatchedLabels((found) => found.forEach((l) => labels.add(l)));
  try {
    const allRaw = await rawStore.getAllForPlatform(adapter.id);
    for (const raw of allRaw) {
      try {
        adapter.normalize(raw);
      } catch {
        // Surfaced separately via the 'parse' failure class; not this diagnostic's job.
      }
    }
  } finally {
    onUnmatchedLabels(null);
  }
  return [...labels];
}

function isKnownFinal(stub: Stub, stored: RawOrder | undefined, adapter: Adapter): boolean {
  if (!stored) return false;
  if (adapter.detail && adapter.needsDetail(stub, stored) && !stored.detail) return false;
  if (stored.placedAt === null) return false;
  const normalized = adapter.normalize(stored);
  if (!normalized) return false;
  return (
    normalized.order.status === 'delivered' ||
    normalized.order.status === 'cancelled' ||
    normalized.order.status === 'failed'
  );
}

async function waitForCapturedHeaders(platformId: PlatformId, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!hasCapturedHeaders(platformId) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return hasCapturedHeaders(platformId);
}

function makeContext(
  tabId: number,
  platformId: PlatformId,
  origin: string,
  capturesHeaders: boolean,
  isRefusal: (json: unknown) => boolean,
): AdapterContext {
  let lastCallAt = 0;

  async function pacedPageFetch(req: PageFetchRequest) {
    const waitMs = PACE_MS - (Date.now() - lastCallAt);
    if (lastCallAt > 0 && waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    const result = await execPageFetch(tabId, req);
    lastCallAt = Date.now();

    const classified = classify(result, isRefusal);
    if (classified.class === 'unauthorized') {
      throw new PlatformCallError('unauthorized', 'platform refused the request');
    }
    if (classified.class === 'unreachable') {
      throw new PlatformCallError('unreachable', `unreachable: HTTP ${result.status}`);
    }
    return result;
  }

  return {
    pageFetch: pacedPageFetch,
    readCookie: (name: string) => execReadCookie(tabId, name),
    readLocalStorage: (key: string) => execReadLocalStorage(tabId, key),
    reloadTab: async () => {
      await reloadTab(tabId);
      await waitForTabReady(tabId, origin, TAB_READY_TIMEOUT_MS);
      if (capturesHeaders) await waitForCapturedHeaders(platformId, TAB_READY_TIMEOUT_MS);
    },
    get headers() {
      return getCapturedHeaders(platformId);
    },
    sleep: keepAliveSleep,
    log: (...args: unknown[]) => console.log(`[${new Date().toISOString()}]`, ...args),
  };
}

async function withRetry<T>(run: () => Promise<T>, tabId: number, origin: string): Promise<T> {
  let lastError: unknown;
  for (const backoffMs of [...BACKOFF_STEPS_MS, null]) {
    try {
      return await run();
    } catch (err) {
      lastError = err;
      if (!(err instanceof PlatformCallError) || err.failureClass !== 'unreachable') throw err;
      if (backoffMs === null) break;
      await keepAliveSleep(backoffMs);
    }
  }
  // Still unreachable after every back-off step: reload once, then retry a final time.
  await reloadTab(tabId);
  await waitForTabReady(tabId, origin, TAB_READY_TIMEOUT_MS);
  try {
    return await run();
  } catch {
    throw lastError;
  }
}

async function upsertOrder(
  adapter: Adapter,
  stub: Stub,
  ctx: AdapterContext,
  mode: SyncMode,
  runId: string,
): Promise<void> {
  const stored = await rawStore.get(adapter.id, stub.orderId);
  const shouldFetchDetail = !!adapter.detail && (mode === 'full' || adapter.needsDetail(stub, stored));

  let detail: unknown = stored?.detail ?? null;
  if (shouldFetchDetail && adapter.detail) {
    detail = await adapter.detail(ctx, stub);
  }

  const raw: RawOrder = {
    platform: adapter.id,
    orderId: stub.orderId,
    placedAt: stub.placedAt ?? stored?.placedAt ?? null,
    status: stub.statusRaw,
    list: stub.raw,
    detail,
    fetchedAt: new Date().toISOString(),
    lastSeenRunId: runId,
  };
  // Some platforms (Zomato) only learn placed_at from the detail call; pull it
  // out now so later known-final checks don't need the detail call again.
  if (raw.placedAt === null) {
    try {
      raw.placedAt = adapter.normalize(raw)?.order.placed_at ?? null;
    } catch {
      // Leave placedAt null; normalize() will be retried on read/export.
    }
  }
  await rawStore.put(raw);
}

const runningPlatforms = new Set<PlatformId>();

export async function resumeSync(adapter: Adapter): Promise<SyncRunResult> {
  const state = await syncStore.get(adapter.id);
  return runSync(adapter, state?.mode ?? 'quick');
}

export async function runSync(adapter: Adapter, mode: SyncMode): Promise<SyncRunResult> {
  if (runningPlatforms.has(adapter.id)) {
    return { status: 'busy', ordersSeen: 0 };
  }
  runningPlatforms.add(adapter.id);
  try {
    return await runSyncLocked(adapter, mode);
  } finally {
    runningPlatforms.delete(adapter.id);
  }
}

async function runSyncLocked(adapter: Adapter, mode: SyncMode): Promise<SyncRunResult> {
  const runId = crypto.randomUUID();
  const existingState = await syncStore.get(adapter.id);
  const effectiveMode: SyncMode = existingState?.lastOkAt ? mode : 'full';

  let state: SyncState = {
    platform: adapter.id,
    mode: effectiveMode,
    status: 'running',
    cursor: existingState?.mode === effectiveMode ? existingState.cursor : null,
    pagesDone: 0,
    ordersSeen: 0,
    startedAt: new Date().toISOString(),
    lastOkAt: existingState?.lastOkAt ?? null,
    lastError: null,
    newestPlacedAt: existingState?.newestPlacedAt ?? null,
    unmatchedLabels: existingState?.unmatchedLabels ?? [],
  };
  pauseRequested.delete(adapter.id);
  await persistSyncState(state);

  let handle: TabHandle | null = null;
  try {
    handle = await findOrOpenTab(adapter.tabMatch);
    await waitForTabReady(handle.tabId, adapter.origin, TAB_READY_TIMEOUT_MS);
    const ctx = makeContext(handle.tabId, adapter.id, adapter.origin, !!adapter.captureHeaders, refusalPredicates[adapter.id]);

    if (adapter.captureHeaders) {
      const ready = await waitForCapturedHeaders(adapter.id, TAB_READY_TIMEOUT_MS);
      if (!ready) {
        await reloadTab(handle.tabId);
        await waitForTabReady(handle.tabId, adapter.origin, TAB_READY_TIMEOUT_MS);
        await waitForCapturedHeaders(adapter.id, TAB_READY_TIMEOUT_MS);
      }
    }

    let cursor = state.cursor;
    for (let page = 0; page < MAX_PAGES_SAFETY_STOP; page++) {
      const { stubs, next } = await withRetry(() => adapter.listPage(ctx, cursor), handle!.tabId, adapter.origin);

      if (effectiveMode === 'quick' && stubs.length > 0) {
        const storedForPage = await Promise.all(stubs.map((s) => rawStore.get(adapter.id, s.orderId)));
        const allFinal = stubs.every((s, i) => isKnownFinal(s, storedForPage[i], adapter));
        if (allFinal) break;
      }

      for (const stub of stubs) {
        await withRetry(() => upsertOrder(adapter, stub, ctx, effectiveMode, runId), handle!.tabId, adapter.origin);
      }

      state.pagesDone += 1;
      state.ordersSeen += stubs.length;
      state.cursor = next;
      cursor = next;
      await persistSyncState(state);

      if (pauseRequested.has(adapter.id)) {
        pauseRequested.delete(adapter.id);
        state.status = 'paused';
        await persistSyncState(state);
        await closeTabIfOwned(handle);
        return { status: 'paused', ordersSeen: state.ordersSeen };
      }

      if (next === null) break;
    }

    state.status = 'idle';
    state.lastOkAt = new Date().toISOString();
    state.cursor = null;
    state.unmatchedLabels = await collectUnmatchedLabels(adapter);
    await persistSyncState(state);
    await closeTabIfOwned(handle);
    return { status: 'idle', ordersSeen: state.ordersSeen };
  } catch (err) {
    if (err instanceof PlatformCallError && err.failureClass === 'unauthorized') {
      state.status = 'error';
      state.lastError = { class: 'unauthorized', message: err.message, at: new Date().toISOString() };
      await persistSyncState(state);
      if (handle) await closeTabIfOwned(handle);
      return { status: 'not_signed_in', ordersSeen: state.ordersSeen };
    }

    const failureClass: FailureClass = err instanceof PlatformCallError ? err.failureClass : 'tab_lost';
    state.status = 'paused';
    state.lastError = {
      class: failureClass,
      message: err instanceof Error ? err.message : String(err),
      at: new Date().toISOString(),
    };
    await persistSyncState(state);
    if (handle) await closeTabIfOwned(handle);
    return { status: 'paused', ordersSeen: state.ordersSeen };
  }
}
