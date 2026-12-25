# ShopSherpa PRD deviations

| Area | Current decision |
| --- | --- |
| Account identity | Email is globally unique because sign-in currently has no organization selector. The PRD describes per-organization uniqueness. |
| Feed upload | The slice accepts direct CSV text in a JSON request capped at 1 MB. Mapping is accepted by the API. Saved maps, remote and scheduled feed runs, raw input retention, large-file streaming (the PRD gives 10 MB and 50 MB in different sections) and browser mapping remain on the P0 checklist. |
| Case-study timing | Keep the PRD's offer details and limits. Use a configurable case-study clock for demo and integration tests so time-sensitive fixtures remain reproducible. |
| Demo data | The first three SKUs follow the PRD merchant example, with a corrected positive kettle price for the happy path. Two additional illustrative SKUs make the five-row slice fixture. A repeat seed preserves existing passwords and permissions. |
| Checkout | Checkout JSON represents money in integer paise. An open quote is the reservation. The slice uses PIN delivery, immediate simulated settlement, and a placed order. Saved addresses, declined payment, shipment status updates, and carrier integration are tracked separately. |
| Agent connection | The buyer manages profiles and issues 30-minute opaque tokens through the authenticated API. The dedicated profile and third-party connection screens remain on the P0 checklist. The migration invalidates legacy long-lived keys. |
| Agent responses | Search returns structured offer facts. Seller names, titles, variant labels and other merchant-entered text stay in the human interface because those fields can contain contact or address details. Authenticated calls have an activity record. The log stores request ID and input hashes for replay, and omits raw purpose text and arguments. |
| Agent spend expiry | Quote expiry ends the reservation at its deadline. Expired ledger holds are marked released when the profile next checks spend or is revoked. |
| Search ranking | Search uses deterministic filters, landed cost and freshness. Merchant reliability contributes a constant until reliability inputs and the T-02 reference case are supported. |
