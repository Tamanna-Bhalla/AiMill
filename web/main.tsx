import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Approval } from './approval.js';
import { Agents } from './agents.js';
import { Consent } from './consent.js';
import { api, ErrorNotice, rupees, useAction, type Session } from './shared.js';

type Offer = { offer_id: string; title: string; variant: string; merchant: string; landed_paise: number; arrival_date: string; stock_status: string };
type Order = { id: string; title: string; quantity: number; total_paise: number; arrival_date: string; status: string };
type FeedReport = { row_count: number; accepted: number; updated: number; rejected: { row: number; sku: string; field: string; reason: string }[] };
function SignIn({ onSignIn }: { onSignIn: (session: Session) => void }) {
  const { busy, error, run } = useAction();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(async () => {
      await api('/auth/login', { email: form.get('email'), password: form.get('password') });
      onSignIn(await api<Session>('/me'));
    });
  };
  return <section className="card narrow">
    <h1>Sign in</h1>
    <form onSubmit={submit}>
      <label>Email<input name="email" type="email" autoComplete="username" required /></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
      <button disabled={busy}>Sign in</button>
    </form>
    <ErrorNotice message={error} />
  </section>;
}

function Search({ session }: { session: Session }) {
  const { busy, error, run } = useAction();
  const [results, setResults] = useState<Offer[] | null>(null);
  const [pin, setPin] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const params = new URLSearchParams();
    for (const [field, value] of form) if (value) params.set(field, String(value));
    setPin(String(form.get('deliver_to') ?? ''));
    void run(async () => {
      const { offers } = await api<{ offers: Offer[] }>('/search?' + params);
      setResults(offers);
    });
  }
  return <>
    <section className="card">
      <h1>Find an offer</h1>
      <form className="search" onSubmit={submit}>
        <label>Search<input name="q" placeholder="Mixer grinder" /></label>
        <label>Delivery PIN<input name="deliver_to" inputMode="numeric" pattern="[1-9][0-9]{5}" required /></label>
        <label>Arrives by<input name="deliver_by" type="date" /></label>
        <button disabled={busy}>Search</button>
      </form>
      <ErrorNotice message={error} />
    </section>
    {results && <section aria-label="Search results" className="stack">
      {results.length === 0 && <p>No available offers match these filters.</p>}
      {results.map(offer => <article className="card offer" key={offer.offer_id}>
        <div><h2>{offer.title}</h2><p>{offer.variant} · {offer.merchant}</p>
          <p>Arrives by {offer.arrival_date}{offer.stock_status !== 'fresh' && ' · Stock to be confirmed'}</p></div>
        <div><strong>{rupees(offer.landed_paise)}</strong>
          <button disabled={busy} onClick={() => void run(async () => {
            const quote = await api<{ quote_id: string }>('/quotes', { offer_id: offer.offer_id, deliver_to: pin }, session);
            window.location.assign('/approve/' + quote.quote_id);
          })}>Get quote</button></div>
      </article>)}
    </section>}
  </>;
}

function MerchantFeed({ session }: { session: Session }) {
  const { busy, error, run } = useAction();
  const [file, setFile] = useState<File>();
  const [mode, setMode] = useState('full');
  const [report, setReport] = useState<FeedReport>();
  function submit(preview: boolean) {
    if (!file) return;
    void run(async () => setReport(await api<FeedReport>('/merchant/feeds/csv', { csv: await file.text(), mode, preview }, session)));
  }
  return <section className="card">
    <h1>Merchant feed</h1>
    <div className="actions">
      <label>Stock CSV<input type="file" accept=".csv,text/csv" onChange={event => {
        setFile(event.currentTarget.files?.[0]); setReport(undefined);
      }} /></label>
      <label>Import mode<select value={mode} onChange={event => { setMode(event.target.value); setReport(undefined); }}>
        <option value="full">Full inventory</option><option value="delta">Stock update</option>
      </select></label>
    </div>
    <div className="actions">
      <button className="secondary" disabled={!file || busy} onClick={() => submit(true)}>Preview CSV</button>
      <button disabled={!file || busy} onClick={() => submit(false)}>Publish CSV</button>
    </div>
    <ErrorNotice message={error} />
    {report && <div role="status">
      <p>{report.accepted} accepted · {report.rejected.length} rejected · {report.updated} published</p>
      {report.rejected.length > 0 && <ul>{report.rejected.map(issue =>
        <li key={issue.row}>Row {issue.row}, {issue.sku} · {issue.field} · {issue.reason}</li>)}</ul>}
    </div>}
  </section>;
}

function Orders({ merchant }: { merchant: boolean }) {
  const [orders, setOrders] = useState<Order[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    api<{ orders: Order[] }>(merchant ? '/merchant/orders' : '/orders')
      .then(result => setOrders(result.orders)).catch(problem => setError(problem.message));
  }, [merchant]);
  return <section className="card">
    <h1>{merchant ? 'Merchant orders' : 'Your orders'}</h1>
    <ErrorNotice message={error} />
    {!orders && !error && <p role="status">Loading orders…</p>}
    {orders?.length === 0 && <p>No orders yet.</p>}
    {orders?.map(order => <article className="order" key={order.id}>
      <h2>{order.title}</h2>
      <p>{order.quantity} × item · {rupees(order.total_paise)} · <span className="status">{order.status}</span></p>
      <p>Expected {order.arrival_date}</p>
    </article>)}
  </section>;
}

function App() {
  const [session, setSession] = useState<Session | null>();
  const { busy, error, run } = useAction();
  useEffect(() => { api<Session>('/me').then(setSession).catch(() => setSession(null)); }, []);
  const path = window.location.pathname;
  const merchant = session?.roles.some(role => role === 'merchant_owner' || role === 'catalogue_manager') ?? false;
  let content: ReactNode;
  if (session === undefined) content = <p role="status">Loading…</p>;
  else if (!session) content = <SignIn onSignIn={setSession} />;
  else if (path.startsWith('/approve/')) content = <Approval id={path.split('/')[2]} session={session} />;
  else if (path === '/agents' && !merchant) content = <Agents session={session} />;
  else if (path.startsWith('/agents/connect/') && !merchant) content = <Consent agentKey={path.split('/')[3]} session={session} />;
  else if (path === '/orders') content = <Orders merchant={merchant} />;
  else if (merchant) content = <MerchantFeed session={session} />;
  else content = <Search session={session} />;
  return <>
    <header><nav aria-label="Main navigation">
      <a className="wordmark" href="/">ShopSherpa</a>
      {session && <><a href="/">{merchant ? 'Feed' : 'Search'}</a><a href="/orders">Orders</a>
        {!merchant && <a href="/agents">My agents</a>}
        <span className="account">{session.full_name}</span>
        <button className="secondary" disabled={busy} onClick={() => void run(async () => {
          await api('/auth/logout', {}, session); setSession(null);
        })}>Sign out</button></>}
    </nav></header>
    <main className="stack"><ErrorNotice message={error} />{content}</main>
  </>;
}

createRoot(document.getElementById('root')!).render(<App />);
