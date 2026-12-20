import { PlatformCallError } from '../lib/errors';
import { pageFetchInPage, readCookieInPage, readLocalStorageInPage } from '../lib/page-fetch';
import type { PageFetchRequest, PageFetchResult } from '../lib/types';

export interface TabHandle {
  tabId: number;
  openedByUs: boolean;
}

export async function findOrOpenTab(tabMatch: string): Promise<TabHandle> {
  const existing = await chrome.tabs.query({ url: tabMatch });
  const found = existing.find((t) => t.id !== undefined);
  if (found?.id !== undefined) {
    return { tabId: found.id, openedByUs: false };
  }
  const origin = new URL(tabMatch.replace(/\*$/, '')).origin;
  const tab = await chrome.tabs.create({ url: origin, active: false });
  if (tab.id === undefined) throw new Error(`failed to open a tab for ${origin}`);
  return { tabId: tab.id, openedByUs: true };
}

export async function closeTabIfOwned(handle: TabHandle): Promise<void> {
  if (!handle.openedByUs) return;
  try {
    await chrome.tabs.remove(handle.tabId);
  } catch {
    // Tab was already closed by the user; nothing to clean up.
  }
}

export async function reloadTab(tabId: number): Promise<void> {
  await chrome.tabs.reload(tabId);
}

/** Resolves once the tab has finished loading a page on `origin`, or after `timeoutMs`. */
export async function waitForTabReady(tabId: number, origin: string, timeoutMs = 20000): Promise<void> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (tab?.status === 'complete' && tab.url?.startsWith(origin)) return;

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      resolve();
    };
    const listener = (updatedTabId: number, changeInfo: chrome.tabs.TabChangeInfo, tabInfo: chrome.tabs.Tab) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete' && tabInfo.url?.startsWith(origin)) {
        finish();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
    const timer = setTimeout(finish, timeoutMs);
  });
}

export async function execPageFetch(tabId: number, req: PageFetchRequest): Promise<PageFetchResult> {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: pageFetchInPage,
    args: [req],
  });
  if (results[0]?.result === undefined) {
    throw new PlatformCallError('tab_lost', `executeScript returned no result for tab ${tabId}`);
  }
  return results[0].result as PageFetchResult;
}

export async function execReadCookie(tabId: number, name: string): Promise<string | null> {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: readCookieInPage,
    args: [name],
  });
  if (results[0]?.result === undefined) {
    throw new PlatformCallError('tab_lost', `executeScript returned no result for tab ${tabId}`);
  }
  return results[0].result as string | null;
}

export async function execReadLocalStorage(tabId: number, key: string): Promise<string | null> {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: readLocalStorageInPage,
    args: [key],
  });
  if (results[0]?.result === undefined) {
    throw new PlatformCallError('tab_lost', `executeScript returned no result for tab ${tabId}`);
  }
  return results[0].result as string | null;
}
