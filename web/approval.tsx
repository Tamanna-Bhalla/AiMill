import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, ErrorNotice, rupees, useAction, type Session } from './shared.js';

type Address = { id: string; label: string; line1: string; pin: string };
type Quote = {
  quote_id: string; title: string; merchant: string; return_policy: string; return_cost_paise: number; deliver_to: string;
  quantity: number; unit_price_paise: number; item_subtotal_paise: number; delivery_paise: number; total_paise: number;
  previous_total_paise: number | null; arrival_date: string; expires_at: string; server_time: string;
  payment_id: string | null; payment_state: 'ready' | 'pending' | 'failed' | 'paid' | null;
  cancelled_at: string | null; declined_at: string | null; prepared_by: string | null; address_id: string | null;
  cancel_reason: 'agent_revoked' | 'limit_lowered' | null;
  agent_id: string | null;
  order: { id: string; status: string } | null;
};

function AddressPicker({ addresses, selected, onSelect, onSave, busy }: {
  addresses: Address[]; selected: string; onSelect: (id: string) => void;
  onSave: (address: { label: string; line1: string; pin: string }) => void; busy: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    onSave({ label: String(fields.get('label')), line1: String(fields.get('line1')), pin: String(fields.get('pin')) });
    setAdding(false);
  };
  return <div className="stack">
    {addresses.length ? <label>Delivery address<select value={selected} onChange={event => onSelect(event.target.value)}>
      <option value="">Choose an address</option>
      {addresses.map(address => <option key={address.id} value={address.id}>{address.label} · {address.line1} · {address.pin}</option>)}
    </select></label> : <p>No delivery addresses saved.</p>}
    {adding ? <form onSubmit={submit}>
      <label>Address label<input name="label" required maxLength={60} /></label>
      <label>Street and city<input name="line1" required maxLength={250} /></label>
      <label>Address PIN<input name="pin" required pattern="[1-9][0-9]{5}" inputMode="numeric" /></label>
      <button disabled={busy}>Save address</button>
    </form> : <button type="button" className="secondary" onClick={() => setAdding(true)}>Add an address</button>}
  </div>;
}

export function Approval({ id, session }: { id: string; session: Session }) {
  const [quote, setQuote] = useState<Quote>();
  const [addressList, setAddressList] = useState<Address[]>([]);
  const [addressesLoading, setAddressesLoading] = useState(true);
  const [addressesError, setAddressesError] = useState('');
  const [selected, setSelected] = useState('');
  const [loadError, setLoadError] = useState<Error>();
  const [reviewing, setReviewing] = useState(true);
  const [seconds, setSeconds] = useState(0);
  const [outcome, setOutcome] = useState('paid');
  const [checking, setChecking] = useState(false);
  const deadline = useRef(0);
  const expiryReview = useRef<string | null>(null);
  const { busy, error, run } = useAction();

  function accept(next: Quote) {
    const left = Math.max(0, Date.parse(next.expires_at) - Date.parse(next.server_time));
    deadline.current = performance.now() + left;
    setSeconds(Math.ceil(left / 1000));
    setChecking(next.payment_state === 'pending' || next.payment_state === 'failed');
    setQuote(next);
    if (next.address_id) setSelected(next.address_id);
    if (next.quote_id !== id) window.history.replaceState(null, '', '/approve/' + next.quote_id);
  }

  async function review(quoteId: string) {
    setReviewing(true);
    setLoadError(undefined);
    try { accept(await api<Quote>('/quotes/' + quoteId + '/review', {}, session)); }
    catch (problem) { setLoadError(problem instanceof Error ? problem : new Error('Quote could not be loaded.')); }
    finally { setReviewing(false); }
  }

  function loadAddresses() {
    setAddressesLoading(true);
    setAddressesError('');
    api<{ addresses: Address[] }>('/addresses').then(({ addresses }) => {
      setAddressList(addresses);
      if (addresses.length === 1) setSelected(value => value || addresses[0].id);
    }).catch(() => setAddressesError('Delivery addresses could not be loaded.')).finally(() => setAddressesLoading(false));
  }

  useEffect(() => {
    void review(id);
    loadAddresses();
  }, [id, session.csrf_token]);

  useEffect(() => {
    const timer = window.setInterval(() => setSeconds(Math.max(0, Math.ceil((deadline.current - performance.now()) / 1000))), 250);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (quote && !seconds && !reviewing && !busy && !checking && !quote.order && !quote.cancelled_at && !quote.declined_at &&
        expiryReview.current !== quote.quote_id) {
      expiryReview.current = quote.quote_id;
      void review(quote.quote_id);
    }
  }, [quote, seconds, reviewing, busy, checking]);

  if (reviewing) return <section className="card narrow"><h1>Review purchase</h1><p role="status">Confirming price and stock with the seller</p></section>;
  if (loadError) {
    if (loadError instanceof ApiError && loadError.status === 404) return <section className="card narrow"><h1>This request was already answered</h1><a href="/">Back to search</a></section>;
    const stockGone = loadError instanceof ApiError && ['OUT_OF_STOCK', 'RESERVED'].includes(loadError.code);
    return <section className="card narrow"><h1>Quote unavailable</h1>
      <ErrorNotice message={stockGone ? 'This stock is no longer available. You have not paid anything.' : loadError.message} />
      <div className="actions"><button onClick={() => void review(quote?.quote_id ?? id)}>Try again</button><a href="/">Back to search</a></div></section>;
  }
  if (!quote) return null;
  if (quote.cancelled_at || quote.declined_at) return <section className="card narrow">
    <h1>This request was already answered</h1><p>{quote.cancel_reason === 'limit_lowered' ?
      'The request was cancelled when the agent limits were lowered.' : quote.cancelled_at ?
        'This agent request was cancelled.' : 'The request was declined.'}</p>
    <a href="/">Back to search</a>
  </section>;
  if (quote.order) return <section className="card narrow">
    <h1>Order placed</h1><p>Paid · {quote.title} · {rupees(quote.total_paise)}</p><p>Arrives {quote.arrival_date}</p>
    <a href="/orders">View orders</a>
  </section>;

  const base = '/quotes/' + quote.quote_id;
  const clock = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  const changes = quote.previous_total_paise !== null && quote.previous_total_paise !== quote.total_paise;
  const price = (amount: number) => 'Rs ' + new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(amount / 100);

  return <section className="card narrow">
    <h1>Review purchase</h1>
    {changes && <p className="change-notice" role="status">Price changed: was {price(quote.previous_total_paise!)}, now {price(quote.total_paise)}. Review the new quote before approving.</p>}
    <h2>{quote.title}</h2><p>{quote.merchant}</p>
    {quote.prepared_by && <p>Prepared by {quote.prepared_by}</p>}
    <dl>
      <div><dt>Item · {quote.quantity} × {rupees(quote.unit_price_paise)}</dt><dd>{rupees(quote.item_subtotal_paise)}</dd></div>
      <div><dt>Delivery</dt><dd>{rupees(quote.delivery_paise)}</dd></div>
      <div><dt>Arrival</dt><dd>{quote.arrival_date} · PIN {quote.deliver_to}</dd></div>
      <div><dt>Return rule</dt><dd>{quote.return_policy}. Changed-mind return cost {rupees(quote.return_cost_paise)}.</dd></div>
      <div><dt>Time remaining</dt><dd><time>{clock}</time></dd></div>
      <div className="total"><dt>Total</dt><dd>{rupees(quote.total_paise)}</dd></div>
    </dl>
    <ErrorNotice message={error} />
    {!quote.payment_id && addressesLoading && <p role="status">Loading delivery addresses…</p>}
    {!quote.payment_id && addressesError && <div><ErrorNotice message={addressesError} />
      <button className="secondary" onClick={loadAddresses}>Retry addresses</button></div>}
    {!quote.payment_id && !addressesLoading && !addressesError && <AddressPicker addresses={addressList} selected={selected} onSelect={setSelected} busy={busy} onSave={fields => {
      void run(async () => {
        const address = await api<Address>('/addresses', fields, session);
        setAddressList(list => [...list, address]); setSelected(address.id);
      });
    }} />}
    {checking && <p className="change-notice" role="status">We are checking your payment</p>}
    <div className="actions">
      {quote.payment_id ? <>
        {!checking && <label>Simulator outcome<select value={outcome} onChange={event => setOutcome(event.target.value)}>
          <option value="paid">Paid</option><option value="pending">Pending</option><option value="failed">Failed</option>
        </select></label>}
        {!checking && <button disabled={busy} onClick={() => void run(async () => {
          setChecking(true);
          try {
            await api('/payments/' + quote.payment_id + '/simulate', { status: outcome }, session);
            accept(await api<Quote>(base));
          } catch (problem) {
            if (problem instanceof ApiError && ['PRICE_CHANGED', 'QUOTE_EXPIRED'].includes(problem.code)) await review(quote.quote_id);
            else setChecking(true);
          }
        })}>Pay in simulator</button>}
        {checking && <button className="secondary" disabled={busy} onClick={() => void run(async () => {
          const status = await api<Quote>(base);
          accept(status);
          if (!status.order) setChecking(true);
        })}>Check payment status</button>}
      </> : <>
        <button disabled={busy || !selected} onClick={() => void run(async () => {
          try {
            await api(base + '/approve', { approved_total_paise: quote.total_paise, address_id: selected }, session);
            accept(await api<Quote>(base));
          } catch (problem) {
            if (problem instanceof ApiError && ['PRICE_CHANGED', 'QUOTE_EXPIRED'].includes(problem.code)) await review(quote.quote_id);
            else throw problem;
          }
        })}>Approve purchase</button>
        <button className="secondary" disabled={busy} onClick={() => void run(async () => {
          await api(base + '/decline', {}, session);
          window.location.assign('/');
        })}>Not now</button>
      </>}
      {quote.agent_id && !checking && <button className="secondary" disabled={busy} onClick={() => void run(async () => {
        await api('/agent-profiles/' + quote.agent_id + '/revoke', {}, session);
        accept(await api<Quote>(base));
      })}>Stop this agent</button>}
    </div>
  </section>;
}
