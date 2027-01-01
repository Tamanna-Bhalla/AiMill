# ShopSherpa in 10 minutes

## Before the audience arrives

- Build the web app once. Use two fresh, migrated and seeded demo databases with separate ignored env files (`.env.consumer` and `.env.trimurti`). Keep the same `SHOP_APP_PASSWORD` if both databases share one PostgreSQL cluster. Use the accounts and credentials from the [setup guide](../README.md#demo-accounts).
- Seed both with `DEMO_CLOCK_START=2026-12-15T09:12:00+05:30` in development mode. Use `node --env-file=.env.consumer --import tsx src/server.ts` for the consumer instance on port **3000**, with that clock, `SHOPSHERPA_URL=http://localhost:3000` and the local payment simulator secret. Start Trimurti with `node --env-file=.env.trimurti --import tsx src/server.ts` on port **3002**, with its runtime clock at **16:30 IST on 17 December 2026**. Keep their terminals separate for the clock change.
- Sign into separate browser profiles or contexts for Ashok, Neha, Imtiaz, Shalini and the three suppliers. Keep the [five-row CSV](../test/fixtures/sahyadri-stock.csv) ready for Ashok. Mitra's demo token lasts 30 minutes. If it has expired, issue a fresh one in **My agents** and use it in the consumer command's environment.
- In the seeded Trimurti RFQ **RFQ-2026-031**, submit the first two quotations from the table below. Fill Nova's form but leave **Submit sealed quote** for the live demo. Offer 500 pieces, one per pack, with validity **30 December 2026, 17:00 IST**. Check **Meets all specifications** on each form. The form takes browser-local time; use an IST browser or enter the equivalent time in the browser's timezone. Keep the quotation deadline at least several minutes ahead when the demo starts.
- Prepare the ranking cue in a terminal with `node --import tsx --test test/ranking.test.ts`. It verifies the exact A/C scores from the [T-02 fixture](../test/ranking.test.ts). The buyer's live result cards show order and reasons. The exact score cue comes from the fixture because the five-row consumer upload contains only one in-stock 750 W red mixer.

| Supplier | Minimum order | Price steps, quantity and Rs per piece | Freight | Delivery |
| --- | ---: | --- | ---: | ---: |
| Prakash Lighting (S1) | 200 | `200: 212` | Rs 6,000 | 7 days |
| Ujjwal Electricals (S2) | 500 | `500: 198` | Rs 9,500 | 14 days |
| Nova Lumen (S3) | 100 | `1: 219`, `100: 211`, `500: 205` on separate lines | Rs 4,000 | 9 days |

## 00:00–04:30 · Consumer purchase and a changed quote

1. **00:00–00:50 · Ashok.** On **Merchant feeds**, choose the CSV, select **Upload sample**, review **Confirm column mapping**, select **Test mapping**, then **Activate**. Open **Catalogue** and point to **VAYU-750-R3**, with **12 in stock** at **Rs 3,499**.
2. **00:50–01:35 · Neha.** Search for `750 watt mixer grinder under 4000, delivered by Saturday`. Point to **750 W**, **Up to ₹4,000**, **PIN 411038** and **Saturday, 19 December**. Open **Why this one?** on the red mixer. Briefly switch to the ranking cue and say “On the fixed A/C case, rank-5 gives **A 98.6** and **C 87.0**, with A first.” Return to Neha's browser.
3. **01:35–02:20 · Mitra and Neha.** Run `node --env-file=.env.consumer --import tsx scripts/mitra.ts` and open the printed link in Neha's profile. Point to **Prepared by Mitra** and **Rs 3,499**. Choose **Home**, then **Approve purchase**. Pause before paying.
4. **02:20–03:20 · Ashok, then Neha.** In Ashok's **Catalogue**, expand **Edit offer terms** on **VAYU-750-R3**, change **Price (Rs)** to `3599` and select **Save offer**. Keep the other terms as shown. In Neha's still-open approval tab select **Pay in simulator** with outcome **Paid**. The old payment attempt is refused. Show the replacement banner **was Rs 3,499, now Rs 3,599** and the new **Approve purchase** button. No order exists yet.
5. **03:20–04:30 · Neha and Ashok.** Confirm **Home**, select **Approve purchase** for **Rs 3,599**, then **Pay in simulator** with **Paid**. Show **Order placed**. Select **View orders** as Neha and **Orders** as Ashok to show the same mixer order. Reopen Ashok's **Catalogue** and show **12 → 11** units.

## 04:30–09:45 · Trimurti RFQ, PO and receiving

1. **04:30–05:30 · Imtiaz, then Nova.** Open **Requests for quotation** and point to **500 LED battens** and the **200 / 200 / 100** delivery split. Select **Open comparison** before **17:00 IST, 17 December** and point out the sealing message. In Nova's supplier inbox select **Submit sealed quote**. Show the submitted version and leave the comparison sealed.
2. **05:30–06:40 · Imtiaz.** Restart only the Trimurti instance with `DEMO_CLOCK_START=2026-12-17T17:00:00+05:30`. Sign in again if the new clock expired the browser session. Reopen the comparison. Read the scores in invitation order **96.5 / 83.6 / 92.4**. Point to landed costs **Rs 1,12,000 / Rs 1,08,500 / Rs 1,06,500** and Ujjwal's **14 days, required 12**. Toggle **Valid only** on and back off to show the difference.
3. **06:40–07:40 · Imtiaz and Shalini.** Select **Choose Nova Lumen**, enter `Nine days meets the deadline and saves Rs 5,500.` and select **Save recommendation**. Explain that **Rs 1,25,670** including **Rs 19,170 GST** exceeds Imtiaz's **Rs 1,00,000** limit. Show **No purchase orders yet**. As Shalini open **Approvals** and select **Approve**. Nova's **Purchase orders** now shows **PO-2026-0093**.
4. **07:40–09:45 · Imtiaz.** Open the PO from **Purchase orders**. Record **296 accepted**, **4 rejected**, reason `Broken in transit`. Record another **200 accepted**. In **Invoiced pieces** enter **500** and select **Record invoice**. Read **500 ordered / 496 accepted / 500 invoiced**, **4-piece difference worth Rs 820**, and **Rs 1,05,680 payable before GST**.
5. **09:45–10:00 · Wrap up.** Point out that Mitra and the quotation assistants prepare suggestions or requests. Neha approves the purchase and Shalini approves the PO.

## What is mocked

| Demo element | What the audience sees |
| --- | --- |
| Dates and actors | The injected 15–17 December 2026 clock and seeded organizations, accounts, suppliers and inventory |
| AI suggestions | Local mock providers for Buyer Assistant, Catalogue Helper, RFQ Drafter and Comparison Writer. Mitra runs a scripted tool sequence with a real scoped token |
| Payments and payouts | The consumer payment simulator and signed-event test fixtures. The PO and receipt record a payable balance without settling an invoice |
| Delivery and verification | Simulated tracking and local terminal verification codes when enabled. This walkthrough uses seeded accounts and no carrier or messaging service |

Stock reservations, price revalidation, ranking, role limits, quote sealing, approvals, PO numbering and receipt calculations run in the application and PostgreSQL.
