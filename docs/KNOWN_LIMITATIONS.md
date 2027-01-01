# Known limitations

## Payment, messaging and fulfilment

- Consumer payments, carrier updates and merchant contact delivery use local demo adapters. Signed payment and refund events are exercised by tests. Live settlement, late-payment refunds and automatic reconciliation remain outside the demo. An incorrect signed amount appears in Operations under Disputes for review.
- Merchant bank-account replacement has a 24-hour delay and an in-app security notice. External delivery of that notice and actual disbursement require integrations.
- One parcel and SKU per consumer order are supported. Working hours are 09:00–18:00 IST on weekdays. The merchant holiday calendar starts empty.
- Phone and email code delivery in production requires live adapters wired into the runtime. Buyer registration and public external-developer onboarding remain separate.

## Sourcing and catalogue

- Imtiaz has ₹1,00,000 spending authority. Shalini's ₹5,00,000 approval limit is a demo assumption. Requests above her limit stay pending for manual handling.
- Supplier prices are sealed to application roles. The PostgreSQL administrator can inspect stored data and needs separate access controls.
- Catalogue Helper batches cover up to 200 offers and suggest power with evidence. Other attributes require entry and review. RFQ draft suggestions cover the case-study quantity, product and simple LED specifications. The Comparison Writer returns three grounded statements from the server facts.
- The external agent surface has five tools, including approval status. The PRD's separate get-offer and external RFQ-draft tools are outside this demo. App-side RFQ drafting is available to requesters.
- T-22 uses one fixed-filter test scenario. Its local measurements do not characterize other traffic, network conditions or production throughput.

## Verification scope

- Docker Compose configuration is validated. Launching containers needs a Docker Engine; this Windows host has no running Docker engine. The fresh-clone setup and separate process workflow use native Node.js and PostgreSQL.
- Production behaviour is verified using automated integration tests. A controlled customer pilot still needs an independent security review, a backup restore exercise, live integrations and an operational support agreement.

The full [deviations log](DEVIATIONS.md) records the implementation decisions tested in the demo.
