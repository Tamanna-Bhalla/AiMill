import { useState, type FormEvent } from 'react';
import { api, ErrorNotice, rupees, useAction, type Session } from './shared.js';
import { Badge, Button, Chip, EmptyState, Field, Skeleton } from './ui.js';

type Filters = { q?: string; category?: string; deliver_to?: string; deliver_by?: string; power_w?: number; max_landed_paise?: number };
type Chip = { field: keyof Filters; label: string };
type Offer = { offer_id: string; title: string; variant: string; merchant: string; landed_paise: number; delivery_paise: number;
  catalogue_product_id: string | null; arrival_label: string; freshness_text: string; reliability: number; why: { for: string; against: string } };
type Result = { offers: Offer[]; chips: Chip[]; left_out: { offer_id: string; title: string; reason: string; landed_paise: number }[];
  empty: { message: string; lowest_landed_paise: number | null } | null };
type Interpretation = { filters: Filters & { max_landed_cost?: number }; chips: Chip[]; note: string | null;
  clarification: { question: string; choices: { label: string; filters: Filters }[] } | null };

export function Search({ session }: { session: Session }) {
  const { busy, error, run } = useAction();
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [filters, setFilters] = useState<Filters>({});
  const [chips, setChips] = useState<Chip[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [clarification, setClarification] = useState<Interpretation['clarification']>(null);
  const [results, setResults] = useState<Result>();
  const [compared, setCompared] = useState<Offer[]>([]);
  const [quoteTarget, setQuoteTarget] = useState<string>();

  async function load(criteria: Filters, words: string) {
    setFilters(criteria);
    setResults(undefined);
    setCompared([]);
    setQuoteTarget(undefined);
    const next = await api<Result>('/search', { filters: criteria, query: words }, session);
    setResults(next);
    setChips(next.chips);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const pin = String(form.get('pin') ?? '');
    const date = String(form.get('date') ?? '');
    const delivery = { ...(pin && { deliver_to: pin }), ...(date && { deliver_by: date }) };
    void run(async () => {
      setResults(undefined); setChips([]); setNote(null); setClarification(null); setCompared([]);
      setSubmitted(query);
      if (!query.trim()) {
        await load(delivery, '');
        return;
      }
      const interpreted = await api<Interpretation>('/search/interpret', { query, ...(pin && { pin_code: pin }) }, session);
      const { max_landed_cost: _priceInRupees, ...criteria } = interpreted.filters;
      setChips(interpreted.chips); setNote(interpreted.note); setClarification(interpreted.clarification);
      await load({ ...criteria, ...delivery }, query);
    });
  }

  async function quote(id: string, pin: string) {
    const created = await api<{ quote_id: string }>('/quotes', { offer_id: id, deliver_to: pin }, session);
    window.location.assign('/approve/' + created.quote_id);
  }

  return <>
    <section className="card search-panel">
      <div className="card-heading"><h1>Find an offer</h1>{filters.deliver_to && <Badge tone="info">Delivery PIN {filters.deliver_to}</Badge>}</div>
      <form className="buyer-search" onSubmit={submit}>
        <Field label="What are you looking for?">{props => <input {...props} value={query} onChange={event => setQuery(event.target.value)}
          placeholder="750 watt mixer grinder under 4000, delivered by Saturday" minLength={2} maxLength={300} />}</Field>
        <button disabled={busy}>Search</button>
        <details className="buyer-delivery-filters">
          <summary>Change filters</summary>
          <div className="feed-filters">
            <label>Delivery PIN<input name="pin" inputMode="numeric" pattern="[1-9][0-9]{5}" /></label>
            <label>Arrives by<input name="date" type="date" /></label>
          </div>
        </details>
      </form>
      {chips.length > 0 && <div><strong>We understood</strong><ul className="search-chips" aria-label="Search filters">
        {chips.map(chip => <li key={chip.field}><Chip disabled={busy}
          label={chip.label} onRemove={() => void run(async () => {
            const next = { ...filters };
            delete next[chip.field];
            if (chip.field === 'deliver_to') delete next.deliver_by;
            setChips(items => items.filter(item => item.field !== chip.field && !(chip.field === 'deliver_to' && item.field === 'deliver_by')));
            await load(next, submitted);
          })}>{chip.field === 'max_landed_paise' && filters.max_landed_paise !== undefined ?
            'Up to ' + rupees(filters.max_landed_paise) + ' incl. delivery' : chip.label}</Chip></li>)}
      </ul></div>}
      {note && <p className="info-note" role="status">{note}</p>}
      {clarification && <div className="actions"><p>{clarification.question}</p>
        {clarification.choices.map(choice => <button key={choice.label} className="secondary" disabled={busy}
          onClick={() => void run(async () => { setClarification(null); await load({ ...filters, ...choice.filters }, submitted); })}>{choice.label}</button>)}
      </div>}
      <ErrorNotice message={error} />
      {error && submitted && !results && <button className="secondary" disabled={busy} onClick={() => void run(() => load(filters, submitted))}>Retry offers</button>}
    </section>
    {busy && !results && <section className="card"><Skeleton label="Finding offers…" /></section>}
    {results?.empty && <section className="card">
      <EmptyState title="No matching offers"><p>{results.empty.message}</p>
        {results.empty.lowest_landed_paise !== null && <p>Lowest available total {rupees(results.empty.lowest_landed_paise)}</p>}
      </EmptyState>
    </section>}
    {compared.length > 0 && <section className="card">
      <h2>Compare offers ({compared.length} of 3)</h2>
      <div className="offer-comparison">{compared.map(offer => <article key={offer.offer_id}>
        <h3>{offer.title}</h3><p>{offer.merchant}</p><strong>{rupees(offer.landed_paise)}</strong>
        <p>Arrives {offer.arrival_label}</p><p>{offer.freshness_text}</p>
        <button className="secondary" onClick={() => setCompared(items => items.filter(item => item.offer_id !== offer.offer_id))}>Remove from comparison</button>
      </article>)}</div>
    </section>}
    {results?.offers.length ? <section className="stack" aria-label="Matching offers">
      {results.offers.map(offer => {
        const selected = compared.some(item => item.offer_id === offer.offer_id);
        return <article className="card buyer-offer" key={offer.offer_id}>
          <header className="buyer-offer-heading">
            <div className="offer-placeholder" aria-hidden="true">{offer.title.charAt(0)}</div>
            <div><h2>{offer.title}</h2><p>{offer.variant} · {offer.merchant}</p>
              <Badge tone="info">Reliability {offer.reliability}</Badge><p className="muted">{offer.freshness_text}</p>
              {offer.catalogue_product_id && <p><a href={'/products/'+offer.catalogue_product_id}>View sellers</a></p>}
            </div>
            <div className="offer-price"><span className="muted">Landed cost</span><strong className="landed-price">{rupees(offer.landed_paise)}</strong>
              <p><Badge tone="success">Arrives {offer.arrival_label}</Badge></p><p className="muted">{offer.delivery_paise ? rupees(offer.delivery_paise) + ' delivery' : 'Free delivery'}</p>
            </div>
          </header>
          <div className="actions">
            <button className="secondary" aria-pressed={selected} disabled={!selected && compared.length === 3}
              onClick={() => setCompared(items => selected ? items.filter(item => item.offer_id !== offer.offer_id) : [...items, offer])}>Compare</button>
            <Button disabled={busy} onClick={() => filters.deliver_to ?
              void run(() => quote(offer.offer_id, filters.deliver_to!)) : setQuoteTarget(offer.offer_id)}>Choose</Button>
          </div>
          <details className="why-box" open><summary>Why this one?</summary><ul><li>{offer.why.for}</li><li>{offer.why.against}</li></ul></details>
          {quoteTarget === offer.offer_id && <form onSubmit={event => {
            event.preventDefault(); const pin = String(new FormData(event.currentTarget).get('pin'));
            void run(() => quote(offer.offer_id, pin));
          }}><label>Delivery PIN<input name="pin" required pattern="[1-9][0-9]{5}" inputMode="numeric" /></label>
            <button disabled={busy}>Continue to quote</button></form>}
        </article>;
      })}
    </section> : null}
    {results?.left_out.length ? <details className="card">
      <summary>{results.left_out.length} {results.left_out.length === 1 ? 'more offer falls' : 'more offers fall'} outside your filters</summary>
      {results.left_out.map(offer => <article className="order" key={offer.offer_id}>
        <h3>{offer.title} · {rupees(offer.landed_paise)}</h3><p>{offer.reason}</p>
      </article>)}
    </details> : null}
  </>;
}
