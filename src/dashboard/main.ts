import {
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  Legend,
  LinearScale,
  Tooltip,
} from 'chart.js';
import {
  feesVsDiscountsByMonth,
  foodVsGroceryShareByMonth,
  hourWeekdayHeatmap,
  monthlySpendByPlatform,
  topMerchantsBySpend,
} from '../lib/chart-data';
import { computeDataHealth } from '../lib/data-health';
import { syncStore } from '../lib/db';
import { debugRawExportJson, downloadFile, itemsToCsv, ordersToCsv, ordersToJson } from '../lib/export';
import { buildItemsByOrderKey, defaultFilters, filterOrders, itemsForOrders, type DashboardFilters } from '../lib/filters';
import { topItemsByQuantity, topItemsBySpend } from '../lib/item-tables';
import { computeKpis } from '../lib/kpis';
import { normalizeAll } from '../lib/normalize-all';
import type { Item, Order, OrderStatus, PlatformId } from '../lib/types';
import { adapters } from '../platforms/registry';

Chart.register(BarController, BarElement, CategoryScale, LinearScale, Tooltip, Legend);

const app = document.getElementById('app')!;
const charts: Chart[] = [];

const ALL_PLATFORMS: PlatformId[] = adapters.map((a) => a.id);
const ALL_STATUSES: OrderStatus[] = ['delivered', 'cancelled', 'failed', 'in_progress', 'other'];

let allOrders: Order[] = [];
let allItems: Item[] = [];
let needsAttention: Array<{ platform: PlatformId; orderId: string }> = [];
let filters: DashboardFilters = defaultFilters();

function destroyCharts(): void {
  for (const chart of charts.splice(0)) chart.destroy();
}

function fmtMoney(n: number | null): string {
  return n === null ? 'n/a' : `₹${n.toFixed(2)}`;
}

function renderFilters(): string {
  return `
    <div class="filters">
      <label>From <input type="date" id="f-from" value="${filters.dateFrom ?? ''}"></label>
      <label>To <input type="date" id="f-to" value="${filters.dateTo ?? ''}"></label>
      <fieldset id="f-platforms">
        <legend>Platforms</legend>
        ${ALL_PLATFORMS.map(
          (p) =>
            `<label><input type="checkbox" value="${p}" ${!filters.platforms || filters.platforms.includes(p) ? 'checked' : ''}> ${p}</label>`,
        ).join('')}
      </fieldset>
      <label>Category
        <select id="f-category">
          <option value="all" ${filters.category === 'all' ? 'selected' : ''}>All</option>
          <option value="food" ${filters.category === 'food' ? 'selected' : ''}>Food</option>
          <option value="grocery" ${filters.category === 'grocery' ? 'selected' : ''}>Grocery</option>
        </select>
      </label>
      <fieldset id="f-statuses">
        <legend>Status</legend>
        ${ALL_STATUSES.map(
          (s) =>
            `<label><input type="checkbox" value="${s}" ${filters.statuses?.includes(s) ? 'checked' : ''}> ${s}</label>`,
        ).join('')}
      </fieldset>
    </div>
  `;
}

function readFiltersFromDom(): void {
  const from = (document.getElementById('f-from') as HTMLInputElement).value;
  const to = (document.getElementById('f-to') as HTMLInputElement).value;
  const platformBoxes = [...document.querySelectorAll<HTMLInputElement>('#f-platforms input:checked')];
  const statusBoxes = [...document.querySelectorAll<HTMLInputElement>('#f-statuses input:checked')];
  const category = (document.getElementById('f-category') as HTMLSelectElement).value as DashboardFilters['category'];

  filters = {
    dateFrom: from || null,
    dateTo: to || null,
    platforms: platformBoxes.length === ALL_PLATFORMS.length ? null : platformBoxes.map((b) => b.value as PlatformId),
    category,
    statuses: statusBoxes.length === 0 ? null : (statusBoxes.map((b) => b.value) as OrderStatus[]),
  };
  render();
}

function barChart(canvasId: string, labels: string[], datasets: Array<{ label: string; data: number[]; stack?: string }>, stacked: boolean): void {
  const canvas = document.getElementById(canvasId) as HTMLCanvasElement | null;
  if (!canvas) return;
  charts.push(
    new Chart(canvas, {
      type: 'bar',
      data: { labels, datasets },
      options: {
        responsive: true,
        scales: { x: { stacked }, y: { stacked } },
        plugins: { legend: { display: datasets.length > 1 } },
      },
    }),
  );
}

function renderHeatmap(orders: Order[]): string {
  const { counts } = hourWeekdayHeatmap(orders);
  const max = Math.max(1, ...counts.flat());
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const cells = counts
    .map(
      (row, weekday) =>
        `<div class="heatmap-row-label">${days[weekday]}</div>` +
        row
          .map((count) => {
            const alpha = count === 0 ? 0.05 : 0.15 + 0.85 * (count / max);
            return `<div class="heatmap-cell" style="background: rgba(37, 99, 235, ${alpha})" title="${count} order(s)">${count || ''}</div>`;
          })
          .join(''),
    )
    .join('');
  return `
    <div class="heatmap">
      <div class="heatmap-row-label"></div>
      ${Array.from({ length: 24 }, (_, h) => `<div class="heatmap-hour-label">${h}</div>`).join('')}
      ${cells}
    </div>
  `;
}

function render(): void {
  destroyCharts();

  const itemsByOrderKey = buildItemsByOrderKey(allItems);
  const filteredOrders = filterOrders(allOrders, itemsByOrderKey, filters);
  const filteredItems = itemsForOrders(allItems, filteredOrders);
  const kpis = computeKpis(filteredOrders);

  const recent = [...filteredOrders].sort((a, b) => (b.placed_at ?? '').localeCompare(a.placed_at ?? '')).slice(0, 50);
  const topBySpend = topItemsBySpend(filteredItems, 20);
  const topByQty = topItemsByQuantity(filteredItems, 20);

  app.innerHTML = `
    <h1>Order History Dashboard</h1>
    <div class="export-menu">
      <button id="export-csv">Export CSV</button>
      <button id="export-json">Export JSON</button>
      <button id="export-debug">Debug export (raw.json)</button>
    </div>

    ${renderFilters()}

    <div class="kpi-row">
      <div class="kpi"><div class="kpi-value">${fmtMoney(kpis.totalPaid)}</div><div class="kpi-label">Total paid</div></div>
      <div class="kpi"><div class="kpi-value">${kpis.orderCount}</div><div class="kpi-label">Orders</div></div>
      <div class="kpi"><div class="kpi-value">${fmtMoney(kpis.avgOrder)}</div><div class="kpi-label">Avg order</div></div>
      <div class="kpi"><div class="kpi-value">${fmtMoney(kpis.totalDiscounts)}</div><div class="kpi-label">Discounts</div></div>
      <div class="kpi"><div class="kpi-value">${fmtMoney(kpis.totalFees)}</div><div class="kpi-label">Fees</div></div>
      <div class="kpi"><div class="kpi-value">${fmtMoney(kpis.totalTips)}</div><div class="kpi-label">Tips</div></div>
    </div>

    <div class="charts-grid">
      <div class="chart-box"><h3>Monthly spend by platform</h3><canvas id="chart-monthly"></canvas></div>
      <div class="chart-box"><h3>Fees vs discounts per month</h3><canvas id="chart-fees"></canvas></div>
      <div class="chart-box"><h3>Top 15 merchants by spend</h3><canvas id="chart-merchants"></canvas></div>
      <div class="chart-box"><h3>Food vs grocery share by month</h3><canvas id="chart-share"></canvas></div>
    </div>
    <div class="chart-box"><h3>Orders by hour &amp; weekday</h3>${renderHeatmap(filteredOrders)}</div>

    <div class="tables-grid">
      <div>
        <h3>Top 20 items by spend</h3>
        <table class="items"><thead><tr><th>Item</th><th>Platform</th><th>Spend</th></tr></thead>
          <tbody>${topBySpend.map((i) => `<tr><td>${i.name}</td><td>${i.platform}</td><td>${fmtMoney(i.totalSpend)}</td></tr>`).join('')}</tbody>
        </table>
      </div>
      <div>
        <h3>Top 20 items by quantity</h3>
        <table class="items"><thead><tr><th>Item</th><th>Platform</th><th>Qty</th></tr></thead>
          <tbody>${topByQty.map((i) => `<tr><td>${i.name}</td><td>${i.platform}</td><td>${i.totalQuantity}</td></tr>`).join('')}</tbody>
        </table>
      </div>
    </div>

    <h3>Recent orders</h3>
    <table class="orders">
      <thead><tr><th></th><th>Date</th><th>Platform</th><th>Merchant</th><th>Status</th><th>Total</th></tr></thead>
      <tbody>
        ${recent
          .map(
            (o, i) => `
          <tr class="order-row" data-i="${i}">
            <td><button class="expand" data-i="${i}">+</button></td>
            <td>${o.placed_at ?? '—'}</td>
            <td>${o.platform}</td>
            <td>${o.merchant}</td>
            <td>${o.status}</td>
            <td>${fmtMoney(o.total_paid)}</td>
          </tr>
          <tr class="order-detail" data-detail-for="${i}" hidden>
            <td colspan="6">
              item_total: ${fmtMoney(o.item_total)} · discount: ${fmtMoney(o.discount)} ·
              delivery: ${fmtMoney(o.delivery_fee)} · platform: ${fmtMoney(o.platform_fee)} ·
              handling: ${fmtMoney(o.handling_fee)} · packing: ${fmtMoney(o.packing_fee)} ·
              small_cart: ${fmtMoney(o.small_cart_fee)} · surge: ${fmtMoney(o.surge_fee)} ·
              taxes: ${fmtMoney(o.taxes)} · tip: ${fmtMoney(o.tip)} · other: ${fmtMoney(o.other_fees)}
            </td>
          </tr>`,
          )
          .join('')}
      </tbody>
    </table>

    <h2>Data health</h2>
    <div id="data-health"></div>
  `;

  const { months: monthlyMonths, byPlatform } = monthlySpendByPlatform(filteredOrders);
  barChart(
    'chart-monthly',
    monthlyMonths,
    Object.entries(byPlatform).map(([platform, data]) => ({ label: platform, data: data!, stack: 'spend' })),
    true,
  );

  const { months: feeMonths, fees, discounts } = feesVsDiscountsByMonth(filteredOrders);
  barChart(
    'chart-fees',
    feeMonths,
    [
      { label: 'Fees', data: fees },
      { label: 'Discounts', data: discounts },
    ],
    false,
  );

  const merchants = topMerchantsBySpend(filteredOrders, 15);
  const merchantsCanvas = document.getElementById('chart-merchants') as HTMLCanvasElement | null;
  if (merchantsCanvas) {
    charts.push(
      new Chart(merchantsCanvas, {
        type: 'bar',
        data: {
          labels: merchants.map((m) => m.merchant),
          datasets: [{ label: 'Spend', data: merchants.map((m) => m.spend) }],
        },
        options: { indexAxis: 'y', responsive: true, plugins: { legend: { display: false } } },
      }),
    );
  }

  const { months: shareMonths, foodPct, groceryPct } = foodVsGroceryShareByMonth(filteredOrders);
  barChart(
    'chart-share',
    shareMonths,
    [
      { label: 'Food %', data: foodPct, stack: 'share' },
      { label: 'Grocery %', data: groceryPct, stack: 'share' },
    ],
    true,
  );

  void renderDataHealth();
  wireEvents();
}

async function renderDataHealth(): Promise<void> {
  const el = document.getElementById('data-health');
  if (!el) return;
  const syncStates = await syncStore.getAll();
  const health = computeDataHealth(allOrders, needsAttention, syncStates, ALL_PLATFORMS);
  el.innerHTML = `
    <table class="health">
      <thead><tr><th>Platform</th><th>Orders</th><th>First</th><th>Last</th><th>Last sync</th><th>Reconciled</th><th>Needs attention</th><th>Unmatched labels</th></tr></thead>
      <tbody>
        ${health
          .map(
            (h) => `
          <tr>
            <td>${h.platform}</td>
            <td>${h.orderCount}</td>
            <td>${h.firstDate ?? '—'}</td>
            <td>${h.lastDate ?? '—'}</td>
            <td>${h.lastSyncAt ? new Date(h.lastSyncAt).toLocaleString() : '—'}</td>
            <td>${h.reconciledPct === null ? 'n/a' : Math.round(h.reconciledPct) + '%'}</td>
            <td>${h.needsAttentionCount}${h.needsAttentionOrderIds.length ? ' (' + h.needsAttentionOrderIds.join(', ') + ')' : ''}</td>
            <td>${h.unmatchedLabels.join(', ') || '—'}</td>
          </tr>`,
          )
          .join('')}
      </tbody>
    </table>
  `;
}

function wireEvents(): void {
  for (const input of document.querySelectorAll('#f-from, #f-to, #f-category')) {
    input.addEventListener('change', readFiltersFromDom);
  }
  for (const box of document.querySelectorAll('#f-platforms input, #f-statuses input')) {
    box.addEventListener('change', readFiltersFromDom);
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>('button.expand')) {
    btn.addEventListener('click', () => {
      const detail = document.querySelector(`[data-detail-for="${btn.dataset.i}"]`) as HTMLElement | null;
      if (detail) detail.hidden = !detail.hidden;
    });
  }

  const itemsByOrderKey = buildItemsByOrderKey(allItems);
  const currentFiltered = filterOrders(allOrders, itemsByOrderKey, filters);
  const currentItems = itemsForOrders(allItems, currentFiltered);

  document.getElementById('export-csv')?.addEventListener('click', () => {
    downloadFile('orders.csv', ordersToCsv(currentFiltered), 'text/csv;charset=utf-8');
    downloadFile('order_items.csv', itemsToCsv(currentItems), 'text/csv;charset=utf-8');
  });
  document.getElementById('export-json')?.addEventListener('click', () => {
    downloadFile('orders.json', ordersToJson(currentFiltered, currentItems), 'application/json');
  });
  document.getElementById('export-debug')?.addEventListener('click', async () => {
    const confirmed = confirm('Debug export includes addresses and phone numbers from raw payloads. Continue?');
    if (!confirmed) return;
    downloadFile('raw.json', await debugRawExportJson(), 'application/json');
  });
}

async function load(): Promise<void> {
  const data = await normalizeAll();
  allOrders = data.orders;
  allItems = data.items;
  needsAttention = data.needsAttention;
  render();
}

void load();
