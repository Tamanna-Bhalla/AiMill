# ShopSherpa PRD deviations

| Area | Current decision |
| --- | --- |
| Account identity | Email is globally unique because sign-in currently has no organization selector. The PRD describes per-organization uniqueness. |
| Feed upload size | The PRD gives 10 MB for uploads (§15.1) and 50 MB for feed runs (§12.3). Use the smaller cap until the feed uploader supports streaming. |
| Case-study timing | Keep the PRD's offer details and limits. Use a configurable case-study clock for demo and integration tests so time-sensitive fixtures remain reproducible. |
