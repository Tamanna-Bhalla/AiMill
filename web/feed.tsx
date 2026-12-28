import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ErrorNotice, rupees, useAction, type Session } from './shared.js';

const base = '/merchant/feeds';
type Mapping = Record<string, string>;
type Format = 'csv' | 'xlsx' | 'json';
type Feed = {
  id: string; name: string; mode: 'full' | 'delta'; status: 'draft' | 'active' | 'paused';
  format: Format;
  schedule_minutes: number; next_run_at: string | null; last_checked_at: string | null; remote: boolean; tested: boolean;
};
type Setup = { headers: string[]; fields: string[]; required: string[]; mapping: Mapping; id: string; tested: boolean };
type Report = {
  row_count: number; accepted: number; updated: number; ignored_older: number; held: number;
  status: 'test' | 'published' | 'failed' | 'stopped'; message?: string; duplicate?: boolean;
};
type Run = { id: string; feed_name: string | null; report: Report; status: Report['status']; checked_at: string; rejected: number;
  reasons: { count: number; reason: string }[] };
type Hold = { id: string; sku: string; base_price_paise: number; proposed_paise: number };

const fieldLabels: Record<string, string> = {
  sku: 'SKU', title: 'Product title', category: 'Category', variant: 'Variant', price: 'Selling price (Rs)',
  stock: 'Stock quantity', pin_codes: 'Delivery PIN range', updated_at: 'Stock updated at', mrp: 'MRP (Rs)',
  description: 'Description', power_w: 'Power (W)', delivery_paise: 'Delivery (paise)', free_delivery_from: 'Free delivery from (Rs)',
  delivery_days: 'Delivery days', return_policy: 'Return rule',
};
const runStatus = { test: 'Test run', published: 'Published', stopped: 'Stopped', failed: 'Source error' };

function timeLabel(value: string) {
  return new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
}

async function fileContent(file: FormDataEntryValue | null | undefined) {
  if (!(file instanceof File) || !file.size) return undefined;
  if (file.size > 10 * 1024 * 1024) throw new Error('Choose a file of 10 MB or less.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  }
  return btoa(binary);
}

function RunHistory({ feeds, revision }: { feeds: Feed[]; revision: number }) {
  const [runs, setRuns] = useState<Run[]>();
  const [error, setError] = useState('');
  const [feed, setFeed] = useState('');
  const [since, setSince] = useState('');
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    setRuns(undefined);
    setError('');
    const params = new URLSearchParams();
    if (feed) params.set('feed', feed);
    if (since) params.set('since', since);
    if (onlyErrors) params.set('errors', 'true');
    api<{ runs: Run[] }>(base + '/runs?' + params).then(result => {
      if (current) setRuns(result.runs);
    }).catch(problem => { if (current) setError(problem.message); });
    return () => { current = false; };
  }, [feed, since, onlyErrors, revision, retry]);

  return <section className="card" aria-labelledby="feed-history">
    <div className="card-heading"><h2 id="feed-history">Run history</h2></div>
    <div className="feed-filters">
      <label>Feed<select value={feed} onChange={event => setFeed(event.target.value)}>
        <option value="">All feeds</option>{feeds.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select></label>
      <label>Checked since<input type="date" value={since} onChange={event => setSince(event.target.value)} /></label>
      <label className="checkbox"><input type="checkbox" checked={onlyErrors} onChange={event => setOnlyErrors(event.target.checked)} /> Only runs with errors</label>
    </div>
    {error && <><ErrorNotice message={error} /><button className="secondary" onClick={() => setRetry(value => value + 1)}>Retry history</button></>}
    {!runs && !error && <p role="status">Loading run history…</p>}
    {runs?.length === 0 && <p>No runs match these filters.</p>}
    {runs?.map(run => {
      const { accepted, updated, ignored_older, held, message } = run.report;
      const changed = Math.min(updated, accepted);
      const parts = [accepted - changed, changed, run.rejected, held];
      return <article className="feed-run" key={run.id}>
        <div className="card-heading"><h3>{run.feed_name ?? 'Direct upload'}</h3><span className="state">{runStatus[run.status]}</span></div>
        <p className="muted">Checked {timeLabel(run.checked_at)} IST</p>
        {message && <p className="change-notice">{message}</p>}
        <div className="run-totals">
          <span>{accepted} accepted</span><span>{updated} changed</span><span>{run.rejected} rejected</span>
          {held > 0 && <span>{held} held</span>}{ignored_older > 0 && <span>{ignored_older} older ignored</span>}
        </div>
        {parts.some(Boolean) && <div className="run-bar" aria-hidden="true">
          {parts.map((amount, i) => <span key={i} className={'run-segment segment-' + i} style={{ flexGrow: amount }} />)}
        </div>}
        {run.rejected > 0 && <details>
          <summary>Errors by reason</summary>
          <ul>{run.reasons.map(item => <li key={item.reason}>{item.reason} ({item.count})</li>)}</ul>
          <a href={'/api/v1' + base + '/runs/' + run.id + '/errors'}>Download errors</a>
        </details>}
      </article>;
    })}
  </section>;
}

export function MerchantFeed({ session }: { session: Session }) {
  const [feeds, setFeeds] = useState<Feed[]>();
  const [loadError, setLoadError] = useState('');
  const [selected, setSelected] = useState('');
  const [format, setFormat] = useState<Format>('csv');
  const [setup, setSetup] = useState<Setup>();
  const [mapping, setMapping] = useState<Mapping>({});
  const [tested, setTested] = useState(false);
  const [report, setReport] = useState<Report>();
  const [holds, setHolds] = useState<Hold[]>();
  const [holdsError, setHoldsError] = useState('');
  const [replacement, setReplacement] = useState<File>();
  const replacementInput = useRef<HTMLInputElement>(null);
  const [revision, setRevision] = useState(0);
  const { busy, error, run } = useAction();
  const active = feeds?.find(feed => feed.id === selected);
  const step = !active ? 1 : active.status === 'draft' && !tested ? 2 : 3;

  async function loadFeeds() {
    setLoadError('');
    try { setFeeds((await api<{ feeds: Feed[] }>(base)).feeds); }
    catch (problem) { setLoadError(problem instanceof Error ? problem.message : 'Feeds could not be loaded.'); }
  }

  async function loadHolds() {
    setHoldsError('');
    try { setHolds((await api<{ holds: Hold[] }>(base + '/price-holds')).holds); }
    catch { setHoldsError('Held prices could not be loaded.'); }
  }

  useEffect(() => { void loadFeeds(); void loadHolds(); }, []);

  async function reload() {
    await Promise.all([loadFeeds(),loadHolds()]);
    setRevision(value => value + 1);
  }

  function setDraft(details: Setup) {
    setSetup(details);
    setMapping(details.mapping);
    setTested(details.tested);
  }

  function pick(id: string) {
    setSelected(id);
    setSetup(undefined);
    setReport(undefined);
    setReplacement(undefined);
    setTested(false);
    if (id && feeds?.find(feed => feed.id === id)?.status === 'draft') {
      void run(async () => setDraft(await api<Setup>(base + '/' + id)));
    }
  }

  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void run(async () => {
      const details = await api<Setup>(base, { name: fields.get('name'), mode: fields.get('mode'), format,
        file: await fileContent(fields.get('file')), url: fields.get('url') || undefined,
        default_pin_codes: fields.get('pins') || undefined, schedule_minutes: Number(fields.get('minutes')) }, session);
      setSelected(details.id); setReport(undefined); setDraft(details);
      await reload();
    });
  }

  function execute(action: 'activate' | 'run') {
    if (!active) return;
    void run(async () => {
      const file = action === 'run' ? await fileContent(replacement) : undefined;
      const { report } = await api<{ report: Report }>(base + '/' + active.id + '/' + action, { file }, session);
      setReport(report);
      if (file) {
        setReplacement(undefined);
        if (replacementInput.current) replacementInput.current.value = '';
      }
      await reload();
    });
  }

  return <>
    <section className="card feed-workspace" aria-labelledby="feed-title">
      <div className="card-heading"><h1 id="feed-title">Merchant feeds</h1>
        {Boolean(feeds?.length) && <label>Select feed<select value={selected} onChange={event => pick(event.target.value)}>
          <option value="">New feed</option>{feeds?.map(feed => <option key={feed.id} value={feed.id}>{feed.name}</option>)}
        </select></label>}
      </div>
      <ol className="feed-steps" aria-label="Feed setup">
        {['Upload','Map columns','Test & activate'].map((label, i) => <li key={label} aria-current={step === i+1 ? 'step' : undefined}>{label}</li>)}
      </ol>
      {loadError && <><ErrorNotice message={loadError} /><button className="secondary" onClick={() => void loadFeeds()}>Retry feeds</button></>}
      {!feeds && !loadError && <p role="status">Loading feeds…</p>}
      {feeds && !active && <form className="feed-form" onSubmit={upload}>
        <p className="feed-wide"><a href={'/api/v1' + base + '/sample'}>Download a sample file</a> or upload your own.</p>
        <label>Feed name<input name="name" defaultValue="Stock inventory" required maxLength={100} /></label>
        <label>Feed format<select value={format} onChange={event => setFormat(event.currentTarget.value as Format)}>
          <option value="csv">CSV</option><option value="xlsx">Excel (XLSX)</option><option value="json">JSON</option>
        </select></label>
        <label>Stock {format.toUpperCase()}<input name="file" type="file" key={format} accept={'.' + format} /></label>
        <label className="feed-wide">Scheduled HTTPS URL (optional)<input name="url" type="url" placeholder="https://supplier.example/stock.csv" /></label>
        <label>Import mode<select name="mode"><option value="full">Full inventory</option><option value="delta">Stock update</option></select></label>
        <label>Schedule (minutes)<input name="minutes" type="number" defaultValue={240} min={5} max={10080} required /></label>
        <label className="feed-wide">Default delivery PIN range (optional)<input name="pins" placeholder="411001-411062" /></label>
        <button disabled={busy}>Upload sample</button>
      </form>}
      {active && <>
        <div className="card-heading"><h2>{active.name}</h2><span className="state">{active.status}</span></div>
        {active.status === 'draft' && setup && <div className="feed-mapping">
          <h3>Confirm column mapping</h3>
          <table>
            <thead><tr><th scope="col">ShopSherpa field</th><th scope="col">Your file column</th></tr></thead>
            <tbody>{setup.fields.map(field => <tr key={field}>
              <th scope="row"><label htmlFor={'feed-map-' + field}>{fieldLabels[field] ?? field}{setup.required.includes(field) ? ' *' : ''}</label></th>
              <td><select id={'feed-map-' + field} value={mapping[field] ?? ''} onChange={event => {
                const next = { ...mapping };
                if (event.target.value) next[field] = event.target.value;
                else delete next[field];
                setMapping(next); setTested(false); setReport(undefined);
              }}><option value="">Skip column</option>{setup.headers.map(header => <option key={header} value={header}>{header}</option>)}</select></td>
            </tr>)}</tbody>
          </table>
          <button className="secondary" disabled={busy} onClick={() => void run(async () => {
            const test = await api<Report>(base + '/' + active.id + '/test', { mapping }, session);
            setReport(test); setTested(test.accepted > 0);
            await reload();
          })}>Test mapping</button>
        </div>}
        {active.status !== 'draft' && <p>Every {active.schedule_minutes} minutes{active.next_run_at && ' · next check ' + timeLabel(active.next_run_at) + ' IST'}</p>}
        {active.status === 'active' && !active.remote && <label>Replacement {active.format.toUpperCase()} for next run (optional)
          <input type="file" accept={'.' + active.format} key={active.id} ref={replacementInput} onChange={event => setReplacement(event.target.files?.[0])} />
        </label>}
        <div className="actions">
          {active.status !== 'active' && <button disabled={busy || (active.status === 'draft' && !tested)}
            onClick={() => execute('activate')}>{active.status === 'paused' ? 'Resume' : 'Activate'}</button>}
          <button className="secondary" disabled={busy || active.status !== 'active'} onClick={() => execute('run')}>Run now</button>
          <button className="secondary" disabled={busy || active.status !== 'active'} onClick={() => void run(async () => {
            await api(base + '/' + active.id + '/pause', {}, session);
            await reload();
          })}>Pause</button>
        </div>
      </>}
      {busy && <p role="status">Checking feed…</p>}
      <ErrorNotice message={error} />
      {report && <p role="status" className="change-notice">{report.message ?? (report.duplicate ?
        'File unchanged. Check time updated.' : report.status === 'test' ?
          report.accepted + ' rows accepted in the test. Nothing was published.' :
          report.accepted + ' rows accepted, ' + report.updated + ' offers changed.')}</p>}
    </section>
    {holdsError && <section className="card"><ErrorNotice message={holdsError} /><button onClick={() => void loadHolds()}>Retry held prices</button></section>}
    {Boolean(holds?.length) && <section className="card"><h2>Price changes to confirm</h2>
      {holds?.map(hold => <article className="feed-run" key={hold.id}>
        <h3>{hold.sku}</h3><p>{rupees(hold.base_price_paise)} → {rupees(hold.proposed_paise)}</p>
        <button disabled={busy} className="secondary" onClick={() => void run(async () => {
          await api(base + '/price-holds/' + hold.id + '/confirm', {}, session);
          await reload();
        })}>Confirm price</button>
      </article>)}
    </section>}
    <RunHistory feeds={feeds ?? []} revision={revision} />
  </>;
}
