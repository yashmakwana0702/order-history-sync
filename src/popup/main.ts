import { rawStore, syncStore } from '../lib/db';
import type { PlatformId, SyncMode, SyncState } from '../lib/types';
import { adapters, getAdapter } from '../platforms/registry';
import type { ProbeResult, ProbeStatus } from '../sw/index';

const app = document.getElementById('app')!;

interface Row {
  platform: PlatformId;
  status: ProbeStatus | 'checking';
  orderCount: number;
  lastSyncAt: string | null;
  syncState: SyncState | null;
}

const rows: Row[] = adapters.map((a) => ({
  platform: a.id,
  status: 'checking',
  orderCount: 0,
  lastSyncAt: null,
  syncState: null,
}));

/** Full-sync time estimate (seconds) for each platform, captured at confirm time, for the ETA display. */
const fullSyncEstimates = new Map<PlatformId, number>();

function statusLabel(status: Row['status']): string {
  switch (status) {
    case 'signed_in':
      return 'Signed in';
    case 'not_signed_in':
      return 'Not signed in';
    case 'unreachable':
      return 'Unreachable';
    default:
      return 'Checking…';
  }
}

/** orderCount (or 300 if unknown) × (2.4s/10 orders for a platform with a detail call, else 1.2s/10). */
function estimateFullSyncSeconds(platform: PlatformId, orderCount: number): number {
  const adapter = getAdapter(platform);
  const count = orderCount > 0 ? orderCount : 300;
  const ratePer10 = adapter?.detail ? 2.4 : 1.2;
  return (count / 10) * ratePer10;
}

function formatSeconds(s: number): string {
  if (s < 60) return `${Math.round(s)}s`;
  return `${Math.round(s / 60)} min`;
}

function progressText(row: Row): string {
  const state = row.syncState;
  if (!state || state.status !== 'running') return '';
  const base = `page ${state.pagesDone + 1}, ${state.ordersSeen} order(s) seen`;
  const estimate = fullSyncEstimates.get(row.platform);
  if (state.mode === 'full' && estimate !== undefined && state.startedAt) {
    const elapsed = (Date.now() - new Date(state.startedAt).getTime()) / 1000;
    const remaining = Math.max(0, estimate - elapsed);
    return `${base} · ETA ~${formatSeconds(remaining)}`;
  }
  return base;
}

function render(): void {
  app.innerHTML = `
    <h1>Order History Sync</h1>
    <div class="top-row">
      <button id="quick-all">Quick sync all</button>
      <button id="full-all">Full sync all</button>
      <button id="open-dashboard">Open dashboard</button>
    </div>
    <table class="platforms">
      <thead>
        <tr><th>Platform</th><th>Status</th><th>Orders</th><th>Last sync</th><th>Progress</th><th></th></tr>
      </thead>
      <tbody>
        ${rows
          .map((r) => {
            const running = r.syncState?.status === 'running';
            return `
          <tr data-platform="${r.platform}">
            <td>${r.platform}</td>
            <td class="status-${r.status}">${statusLabel(r.status)}</td>
            <td>${r.orderCount}</td>
            <td>${r.lastSyncAt ? new Date(r.lastSyncAt).toLocaleString() : '—'}</td>
            <td class="progress">${progressText(r)}</td>
            <td>
              ${
                running
                  ? `<button class="pause" data-platform="${r.platform}">Pause</button>`
                  : `<button class="quick" data-platform="${r.platform}">Quick</button>
                     <button class="full" data-platform="${r.platform}">Full</button>
                     ${r.syncState?.status === 'paused' ? `<button class="resume" data-platform="${r.platform}">Resume</button>` : ''}`
              }
            </td>
          </tr>`;
          })
          .join('')}
      </tbody>
    </table>
  `;

  document.getElementById('quick-all')?.addEventListener('click', () => syncAll('quick'));
  document.getElementById('full-all')?.addEventListener('click', () => confirmAndSyncAllFull());
  document.getElementById('open-dashboard')?.addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('dashboard.html') });
  });
  for (const btn of document.querySelectorAll<HTMLButtonElement>('button.quick')) {
    btn.addEventListener('click', () => sync(btn.dataset.platform as PlatformId, 'quick'));
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>('button.full')) {
    btn.addEventListener('click', () => confirmAndSync(btn.dataset.platform as PlatformId));
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>('button.resume')) {
    btn.addEventListener('click', () => resume(btn.dataset.platform as PlatformId));
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>('button.pause')) {
    btn.addEventListener('click', () => pause(btn.dataset.platform as PlatformId));
  }
}

async function refreshCounts(): Promise<void> {
  for (const row of rows) {
    const [raw, state] = await Promise.all([rawStore.getAllForPlatform(row.platform), syncStore.get(row.platform)]);
    row.orderCount = raw.length;
    row.lastSyncAt = state?.lastOkAt ?? null;
    row.syncState = state ?? null;
  }
  render();
}

async function refreshProbes(): Promise<void> {
  const results: ProbeResult[] = await chrome.runtime.sendMessage({ type: 'probeAll' });
  for (const result of results) {
    const row = rows.find((r) => r.platform === result.platform);
    if (row) row.status = result.status;
  }
  render();
}

async function sync(platform: PlatformId, mode: SyncMode): Promise<void> {
  await chrome.runtime.sendMessage({ type: 'sync', platform, mode });
  await refreshCounts();
}

async function syncAll(mode: SyncMode): Promise<void> {
  await chrome.runtime.sendMessage({ type: 'syncAll', mode });
  await refreshCounts();
}

async function resume(platform: PlatformId): Promise<void> {
  await chrome.runtime.sendMessage({ type: 'resume', platform });
  await refreshCounts();
}

async function pause(platform: PlatformId): Promise<void> {
  await chrome.runtime.sendMessage({ type: 'pause', platform });
}

function confirmAndSync(platform: PlatformId): void {
  const row = rows.find((r) => r.platform === platform);
  const seconds = estimateFullSyncSeconds(platform, row?.orderCount ?? 0);
  const ok = confirm(`${platform}: ~${row?.orderCount || '300 (estimated)'} orders, about ${formatSeconds(seconds)}. Start a Full sync?`);
  if (!ok) return;
  fullSyncEstimates.set(platform, seconds);
  void sync(platform, 'full');
}

function confirmAndSyncAllFull(): void {
  const totalSeconds = rows.reduce((sum, r) => sum + estimateFullSyncSeconds(r.platform, r.orderCount), 0);
  const ok = confirm(`Full sync all platforms: about ${formatSeconds(totalSeconds)} total. Continue?`);
  if (!ok) return;
  for (const row of rows) {
    fullSyncEstimates.set(row.platform, estimateFullSyncSeconds(row.platform, row.orderCount));
  }
  void syncAll('full');
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  let changed = false;
  for (const [key, change] of Object.entries(changes)) {
    if (!key.startsWith('syncState:')) continue;
    const platform = key.slice('syncState:'.length) as PlatformId;
    const row = rows.find((r) => r.platform === platform);
    if (row) {
      row.syncState = (change.newValue as SyncState | undefined) ?? null;
      row.lastSyncAt = row.syncState?.lastOkAt ?? row.lastSyncAt;
      changed = true;
    }
  }
  if (changed) render();
});

// Keeps the ETA countdown ticking between storage checkpoints (which only
// land once per page, possibly seconds apart).
setInterval(() => {
  if (rows.some((r) => r.syncState?.status === 'running')) render();
}, 1000);

render();
void refreshCounts();
void refreshProbes();
