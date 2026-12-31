
import { useEffect, useState, type FormEvent } from 'react';
import type { ComparedOffer, SourcingComparison } from '../src/sourcing-comparison.js';
import { api, ErrorNotice, rupees, useAction, type Session } from './shared.js';

export function ComparisonPage({ id, session }: { id: string; session: Session }) {
  const [comparison,setComparison] = useState<SourcingComparison>();
  const [validOnly,setValidOnly] = useState(false);
  const [freight,setFreight] = useState(true);
  const [picked,setPicked] = useState<ComparedOffer>();
  const [notice,setNotice] = useState('');
  const [suggestion,setSuggestion] = useState<string>();
  const loading = useAction();
  const decision = useAction();
  const writing = useAction();
  const requester = session.roles.includes('requester');
  const path = '/rfqs/' + id;
  useEffect(() => {
    setComparison(undefined);
    void loading.run(async () => setComparison(await api<SourcingComparison>(path + '/comparison?freight=' + (freight ? '1' : '0'))));
  }, [path,freight]);

  function recommend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!picked) return;
    const form = new FormData(event.currentTarget);
    void decision.run(async () => {
      const exception = String(form.get('exception') ?? '').trim();
      const result = await api<{ status: string; order?: { number: string } }>(path + '/award',{
        quote_id: picked.id, reason: form.get('reason'), ...(exception && { exception_reason: exception }),
      },session);
      setNotice(result.order ? result.order.number + ' sent to ' + picked.supplier + '.' : 'Sent for company approval.');
      setPicked(undefined);
    });
  }

  const quotes = comparison?.quotes.filter(q => !validOnly || q.valid) ?? [];
  return <section className="card sourcing-comparison">
    <p><a href="/">Requests for quotation</a></p><h1>Compare supplier quotations</h1>
    {comparison && <p>{comparison.reference} · {comparison.title} · {comparison.quantity} pieces</p>}
    <ErrorNotice message={loading.error} />
    {!comparison && !loading.error && <p role="status">Loading quotations…</p>}
    {comparison?.one_supplier && <p className="change-notice">Only one supplier answered. Give an extra reason to proceed.</p>}
    {comparison && <>
      <div className="actions">
        <a href={'/api/v1' + path + '/export/pdf'}>Download PDF</a>
        <a href={'/api/v1' + path + '/export/xlsx'}>Download XLSX</a>
        <label className="checkbox"><input type="checkbox" checked={validOnly} onChange={e => setValidOnly(e.target.checked)} />Valid only</label>
        <label className="checkbox"><input type="checkbox" checked={!freight} onChange={e => {
          setPicked(undefined); setSuggestion(undefined); setFreight(!e.target.checked);
        }} disabled={writing.busy} />Without freight</label>
      </div>
      {!quotes.length ? <p>{validOnly ? 'No quotations meet all conditions.' : 'No suppliers answered.'}</p> :
        <div className="sourcing-table" tabIndex={0} role="region" aria-label="Supplier comparison">
          <table><thead><tr><th scope="col">Terms</th>{quotes.map(q => <th scope="col" key={q.id}><span className="muted">S{comparison.quotes.indexOf(q) + 1}</span> {q.supplier}
            {q.id === comparison.best_value_id && <span className="state">Best value</span>}</th>)}</tr></thead>
            <tbody>
              <ComparisonRow label="Landed cost" quotes={quotes} value={q => rupees(q.landed_paise)} />
              <ComparisonRow label="Per piece" quotes={quotes} value={q => rupees(q.per_unit_paise)} />
              <ComparisonRow label="GST (18%)" quotes={quotes} value={q => rupees(q.gst_paise)} />
              <ComparisonRow label="Total with GST" quotes={quotes} value={q => rupees(q.total_paise)} />
              <ComparisonRow label="Delivery" quotes={quotes} value={q => q.days + ' days'} />
              <ComparisonRow label="Quantity" quotes={quotes} value={q => q.quantity + ' of ' + comparison.quantity} />
              <ComparisonRow label="On-time share" quotes={quotes} value={q => q.reliability + '%'} />
              <ComparisonRow label="Score" quotes={quotes} value={q => q.points.toFixed(1)} />
              <ComparisonRow label="Conditions" quotes={quotes} value={q => q.unmet.join(' · ') || 'Met'} />
              {requester && freight && <tr><th scope="row">Recommendation</th>{quotes.map(q => <td key={q.id}>
                <button className="secondary" onClick={() => { setNotice(''); setPicked(q); }}>Choose {q.supplier}</button>
              </td>)}</tr>}
            </tbody></table>
        </div>}
      {comparison.differences.map(text => <p className="muted" key={text}>{text}</p>)}
      {requester && comparison.quotes.length>0 && <>
        <button className="secondary" disabled={writing.busy} onClick={()=>void writing.run(async()=>{
          setSuggestion(undefined);
          const result=await api<{sentences:string[]}>(path+'/comparison/suggestion',{freight},session);
          if (result.sentences.length) setSuggestion(result.sentences.join('\n'));
        })}>Suggest comparison summary</button>
        {writing.busy && <p role="status">Writing a comparison summary…</p>}
        {suggestion!==undefined && <label>Suggested comparison summary<textarea rows={4} value={suggestion}
          onChange={event=>setSuggestion(event.target.value)} /></label>}
      </>}
    </>}
    {picked && <form onSubmit={recommend}>
      <h2>Recommend {picked.supplier}</h2>
      <label>Reason<textarea name="reason" minLength={10} maxLength={2000} required /></label>
      {(!picked.valid || comparison?.one_supplier) && <label>Extra reason<textarea name="exception" minLength={10} maxLength={2000} required /></label>}
      <button disabled={decision.busy}>Save recommendation</button>
    </form>}
    {notice && <p role="status">{notice}</p>}<ErrorNotice message={decision.error} />
  </section>;
}

function ComparisonRow({ label, quotes, value }: { label: string; quotes: ComparedOffer[]; value: (quote: ComparedOffer) => string }) {
  return <tr><th scope="row">{label}</th>{quotes.map(q => <td key={q.id}>{value(q)}</td>)}</tr>;
}
