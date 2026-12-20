# Order History Sync

A Chrome (Manifest V3) extension that pulls **your own** order history from Indian food and quick-commerce apps into your browser, then gives you a spending dashboard and full-fidelity CSV/JSON exports.

| Platform | What syncs |
| --- | --- |
| Zomato | Orders, dishes, delivery/packing/platform fees, taxes, every discount type, coupon code |
| Swiggy Food | Orders, dishes, fees, taxes, tip |
| Swiggy Instamart | Orders, items, handling/delivery/surge/late-night fees, coupons |
| Blinkit | Orders, items with MRP and pack size, fees, product discount |
| Zepto | Orders, items with MRP, fees and waivers |

Bill parsing was checked against real accounts: the item total minus discounts plus fees matches the amount paid on ~99% of Zomato orders and 100% of Swiggy and Blinkit orders. Instamart sometimes applies a small adjustment it doesn't show as a bill line; those orders are flagged in the data health panel.

## Privacy

- **Local only.** Everything stays in your browser's IndexedDB. No server, no analytics, no remote code.
- **Read-only.** It only calls each site's order-history endpoints, from inside your own signed-in tab, at one request per 1.2 s. It never touches carts, payments, addresses or login.
- **Exports leave out personal data.** No address, phone number or recipient name in the CSV/JSON exports. A separate "debug export" of raw responses exists for fixing parsers; it does contain that data, and it warns you before saving.

## Install

1. Download `order-history-sync-v0.1.0.zip` from the [latest release](../../releases/latest) and unzip it.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the unzipped folder.
3. Sign in to the sites you use (zomato.com, swiggy.com, blinkit.com, zepto.com) in the same Chrome profile.

## Use

- **Popup:** per-platform **Quick sync** (new and in-progress orders, seconds) and **Full sync** (whole history; shows an estimate first), plus **Sync all**, **Pause** and **Resume**.
- **Dashboard:** filters by date, platform, food/grocery and status; KPIs; monthly spend by platform; fees vs discounts; top merchants; hour × weekday heatmap; top items; a data health panel.
- **Export:** `orders.csv` + `order_items.csv` (join on `platform` + `order_id`) and `orders.json`, all following the dashboard filters.

Fee columns are `null` when a platform doesn't expose that fee, and `0` when it was charged as zero.

## Develop

```bash
npm install
npm test        # vitest, dummy fixtures only
npm run build   # outputs dist/ — load it unpacked
```

Each platform is one pure adapter module in `src/platforms/` (list, detail, normalize). Raw responses are stored verbatim, and rows are derived from them on read. Fixing a parser needs no re-sync; just bump `parserVersion`.

## Disclaimer

Unofficial and not affiliated with Zomato, Swiggy, Blinkit or Zepto. It relies on their private web APIs, which can change without notice. Use it for your own account's data only.

Credits for the prior work referenced are in [NOTICE](NOTICE).
