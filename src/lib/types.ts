export type PlatformId = 'zomato' | 'swiggy' | 'instamart' | 'blinkit' | 'zepto';
export type Category = 'food' | 'grocery';
export type OrderStatus = 'delivered' | 'cancelled' | 'failed' | 'in_progress' | 'other';
export type Diet = 'veg' | 'non-veg' | 'egg' | null;
export type SyncMode = 'quick' | 'full';
export type SyncStatus = 'idle' | 'running' | 'paused' | 'error';
export type FailureClass = 'unauthorized' | 'unreachable' | 'tab_lost' | 'parse';

export interface PageFetchRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export interface PageFetchResult {
  status: number;
  body: string;
}

export interface AdapterContext {
  pageFetch(req: PageFetchRequest): Promise<PageFetchResult>;
  /** Reads a cookie's value from the page's own `document.cookie`. Null if absent. */
  readCookie(name: string): Promise<string | null>;
  /** Reads a key from the page's own `window.localStorage`. Null if absent. */
  readLocalStorage(key: string): Promise<string | null>;
  /**
   * Reloads the tab and waits for it to settle — and, for an adapter that
   * declares `captureHeaders`, for a fresh header snapshot — before resolving.
   * For a platform whose access token can go stale without being a real
   * sign-out (Zepto's 1h JWT), the adapter calls this itself on the first
   * `unauthorized` and retries once, rather than the orchestrator special-casing it.
   */
  reloadTab(): Promise<void>;
  headers: Record<string, string>;
  sleep(ms: number): Promise<void>;
  log(...args: unknown[]): void;
}

/** One entry from a platform's list/history call, before any detail call. */
export interface Stub {
  orderId: string;
  placedAt: string | null;
  statusRaw: string;
  raw: unknown;
}

/** Opaque, JSON-serializable resume point. Shape is per-platform. */
export type Cursor = unknown;

export interface ListPageResult {
  stubs: Stub[];
  next: Cursor | null;
}

export interface RawOrder {
  platform: PlatformId;
  orderId: string;
  placedAt: string | null;
  status: string;
  list: unknown;
  detail: unknown | null;
  fetchedAt: string;
  lastSeenRunId: string | null;
}

export interface Order {
  platform: PlatformId;
  category: Category;
  order_id: string;
  placed_at: string | null;
  status: OrderStatus;
  status_raw: string;
  merchant: string;
  item_total: number | null;
  discount: number | null;
  coupon_code: string | null;
  delivery_fee: number | null;
  packing_fee: number | null;
  platform_fee: number | null;
  handling_fee: number | null;
  small_cart_fee: number | null;
  surge_fee: number | null;
  taxes: number | null;
  tip: number | null;
  donation: number | null;
  other_fees: number | null;
  total_paid: number;
  payment_method: string | null;
  n_lines: number;
  n_units: number;
  address_label: string | null;
  bill_reconciled: boolean;
  parser_version: number;
}

export interface Item {
  platform: PlatformId;
  order_id: string;
  line_no: number;
  name: string;
  sku: string | null;
  pack_label: string | null;
  quantity: number;
  unit_price: number | null;
  line_total: number | null;
  mrp: number | null;
  diet: Diet;
  tags: string;
  category: Category | null;
}

export interface Adapter {
  id: PlatformId;
  category: Category;
  origin: string;
  tabMatch: string;
  captureHeaders?: { urlPrefix: string; names: string[] };
  listPage(ctx: AdapterContext, cursor: Cursor | null): Promise<ListPageResult>;
  needsDetail(stub: Stub, stored?: RawOrder): boolean;
  detail?(ctx: AdapterContext, stub: Stub): Promise<unknown>;
  normalize(raw: RawOrder): { order: Order; items: Item[] } | null;
  parserVersion: number;
}

export interface SyncState {
  platform: PlatformId;
  mode: SyncMode;
  status: SyncStatus;
  cursor: Cursor | null;
  pagesDone: number;
  ordersSeen: number;
  startedAt: string | null;
  lastOkAt: string | null;
  lastError: { class: FailureClass; message: string; at: string } | null;
  newestPlacedAt: string | null;
  /** Bill-line labels the shared parser couldn't categorize, for the data health panel. */
  unmatchedLabels: string[];
}
