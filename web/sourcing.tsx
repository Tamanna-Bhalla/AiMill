
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ErrorNotice, useAction, type Session } from './shared.js';

type Rfq = {
  id: string; reference: string; title: string; quantity: number; answer_by: string; required_by: string;
  sent_at?: string; latest_version?: number; attributes: { name: string; value: string }[];
  deliveries?: { destination: string; quantity: number }[];
};
type Supplier = { id: string; name: string };
type Question = { id: string; question: string; answer?: string };

const date = (time: string) => new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
}).format(new Date(time)) + ' IST';
const get = (form: FormData, name: string) => String(form.get(name) ?? '');
const lines = (form: FormData, name: string) => get(form,name).split(/\r?\n/).filter(row => row.trim()).map(row =>
  row.split(':').map(value => value.trim()));
const iso = (form: FormData, name: string) => new Date(get(form,name)).toISOString();

function useSource<T>(path: string) {
  const [data,setData] = useState<T>();
  const action = useAction();
  const load = useCallback(async () => setData(await api<T>(path)),[path]);
  return { data, load, ...action };
}

function Questions({ rfq, session, supplier }: { rfq: Rfq; session: Session; supplier: boolean }) {
  const [questions,setQuestions] = useState<Question[]>();
  const action = useAction();
  const path = '/rfqs/' + rfq.id + '/questions';
  const refresh = useCallback(async () => setQuestions(await api<Question[]>(path)),[path]);
  useEffect(() => { void action.run(refresh); }, [refresh]);
  function submit(event: FormEvent<HTMLFormElement>, id?: string) {
    event.preventDefault();
    const form = event.currentTarget;
    const message = get(new FormData(form),'message');
    void action.run(async () => {
      await api(id ? path + '/' + id + '/answer' : path,{ message },session);
      form.reset();
      await refresh();
    });
  }
  return <details className="sourcing-questions"><summary>Supplier questions</summary>
    {!questions && !action.error && <p role="status">Loading questions…</p>}
    {questions?.length === 0 && <p>No questions yet.</p>}
    {questions?.map(q => <article className="order" key={q.id}>
      <p>{q.question}</p>
      {q.answer ? <p>{q.answer}</p> : !supplier && session.roles.includes('requester')
        ? <form onSubmit={event => submit(event,q.id)}><label>Shared answer<input name="message" required maxLength={2000} /></label>
          <button disabled={action.busy}>Publish answer</button></form> : <p className="muted">Awaiting answer</p>}
    </article>)}
    {supplier && <form onSubmit={event => submit(event)}><label>Ask the requester<input name="message" required maxLength={2000} /></label>
      <button disabled={action.busy}>Send question</button></form>}
    <ErrorNotice message={action.error} />
  </details>;
}

function Draft({ session, refresh }: { session: Session; refresh: () => Promise<void> }) {
  const action = useAction();
  const drafting = useAction();
  const [need,setNeed] = useState('');
  const [draft,setDraft] = useState({ title:'', item_key:'', quantity:'', attributes:'' });
  const [questions,setQuestions] = useState<string[]>([]);
  const [draftNotice,setDraftNotice] = useState('');
  function suggest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void drafting.run(async () => {
      setDraftNotice('');
      const {suggestion}=await api<{suggestion:{title:string;item_key:string;quantity:number;
        attributes:{name:string;value:string}[];questions:string[]}|null}>('/rfqs/draft-suggestion',{need},session);
      if (!suggestion) { setQuestions([]); setDraftNotice('A suggestion is unavailable. Complete the draft below.'); return; }
      setDraft({title:suggestion.title,item_key:suggestion.item_key,quantity:String(suggestion.quantity),
        attributes:suggestion.attributes.map(item=>item.name+': '+item.value).join('\n')});
      setQuestions(suggestion.questions);
      setDraftNotice('Review and edit the suggested draft before saving.');
    });
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    void action.run(async () => {
      await api('/rfqs',{
        title: get(form,'title'), item_key: get(form,'item_key'), quantity: Number(form.get('quantity')),
        answer_by: iso(form,'answer_by'), required_by: iso(form,'required_by'),
        attributes: lines(form,'attributes').map(([name,value]) => ({ name,value })),
        deliveries: lines(form,'deliveries').map(([destination,quantity]) => ({ destination,quantity: Number(quantity) })),
        weights: { price: Number(form.get('price')), speed: Number(form.get('speed')), reliability: Number(form.get('reliability')) },
      },session);
      element.reset();
      setDraft({title:'',item_key:'',quantity:'',attributes:''});
      setNeed(''); setQuestions([]); setDraftNotice('');
      await refresh();
    });
  }
  return <details className="card"><summary>New RFQ</summary>
    <form onSubmit={suggest}>
      <label>Describe what you need<textarea required maxLength={1000} value={need} onChange={event=>setNeed(event.target.value)}
        placeholder="Need 500 LED battens, 20 W, 4 feet" /></label>
      <button className="secondary" disabled={drafting.busy || action.busy}>Suggest draft</button>
    </form>
    {draftNotice && <p role="status">{draftNotice}</p>}
    {questions.length>0 && <ul>{questions.map(question=><li key={question}>{question}</li>)}</ul>}
    <ErrorNotice message={drafting.error} />
    <form className="feed-form" onSubmit={submit}>
      <label>Title<input required name="title" maxLength={200} value={draft.title} onChange={event=>setDraft({...draft,title:event.target.value})} /></label>
      <label>Item identifier<input required name="item_key" maxLength={200} value={draft.item_key} onChange={event=>setDraft({...draft,item_key:event.target.value})} /></label>
      <label>Quantity<input required name="quantity" type="number" min="1" value={draft.quantity} onChange={event=>setDraft({...draft,quantity:event.target.value})} /></label>
      <label>Answer by (local time)<input required name="answer_by" type="datetime-local" /></label>
      <label>Required by (local time)<input required name="required_by" type="datetime-local" /></label>
      <label>Specifications (name: value, one per line)<textarea name="attributes" rows={3} required value={draft.attributes}
        onChange={event=>setDraft({...draft,attributes:event.target.value})} /></label>
      <label>Deliveries (place: quantity, one per line)<textarea name="deliveries" rows={3} required /></label>
      <label>Price weight<input type="number" min="0" max="100" defaultValue="50" name="price" required /></label>
      <label>Speed weight<input type="number" min="0" max="100" defaultValue="25" name="speed" required /></label>
      <label>Reliability weight<input type="number" min="0" max="100" defaultValue="25" name="reliability" required /></label>
      <button disabled={action.busy || drafting.busy}>Save draft</button>
    </form><ErrorNotice message={action.error} />
  </details>;
}

function Invitation({ rfq, session, refresh }: { rfq: Rfq; session: Session; refresh: () => Promise<void> }) {
  const { data,load,error,run,busy } = useSource<Supplier[]>('/rfqs/suppliers');
  const [suppliers,setSuppliers] = useState<string[]>([]);
  useEffect(() => { if (!data) void run(load); }, [load]);
  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => { await api('/rfqs/' + rfq.id + '/send',{ suppliers },session); await refresh(); });
  }
  return <form onSubmit={send}>
    <fieldset><legend>Invite at least two active suppliers</legend>
      {!data && !error && <p role="status">Loading suppliers…</p>}
      {data?.length === 0 && <p>No active suppliers found.</p>}
      {data?.map(s => <label className="checkbox" key={s.id}><input type="checkbox" checked={suppliers.includes(s.id)} onChange={event => setSuppliers(event.target.checked ? [...suppliers,s.id] : suppliers.filter(id => id !== s.id))} />{s.name}</label>)}
    </fieldset>
    <button disabled={busy || suppliers.length < 2}>Send RFQ</button><ErrorNotice message={error} />
  </form>;
}

function QuoteForm({ rfq, session, refresh }: { rfq: Rfq; session: Session; refresh: () => Promise<void> }) {
  const action = useAction();
  const [result,setResult] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    void action.run(async () => {
      const quote = await api<{ version: number; late: boolean }>('/rfqs/' + rfq.id + '/quotes',{
        quantity: Number(f.get('quantity')), units_per_pack: Number(f.get('pack')), minimum_quantity: Number(f.get('moq')),
        freight_paise: Math.round(Number(f.get('freight')) * 100), delivery_days: Number(f.get('days')),
        valid_until: iso(f,'valid_until'), meets_specification: f.get('specification') === 'on',
        steps: lines(f,'steps').map(([quantity,price]) => ({
          minimum_quantity: Number(quantity), pack_price_paise: Math.round(Number(price) * 100),
        })),
      },session);
      setResult('Version ' + quote.version + (quote.late ? ' recorded as late.' : ' submitted.'));
      await refresh();
    });
  }
  return <details className="sourcing-questions"><summary>{rfq.latest_version ? 'Revise quotation' : 'Submit quotation'}</summary>
    <form className="feed-form" onSubmit={submit}>
      <label>Quantity offered<input required name="quantity" type="number" min="1" defaultValue={rfq.quantity} /></label>
      <label>Units per pack<input required name="pack" type="number" min="1" defaultValue="1" /></label>
      <label>Minimum quantity<input required name="moq" type="number" min="1" defaultValue="1" /></label>
      <label>Freight (Rs)<input required name="freight" type="number" min="0" step="0.01" /></label>
      <label>Delivery days<input required name="days" type="number" min="1" /></label>
      <label>Valid until (local time)<input required name="valid_until" type="datetime-local" /></label>
      <label className="feed-wide">Price steps (minimum pieces: Rs per pack, one per line)<textarea name="steps" rows={3} required /></label>
      <label className="checkbox feed-wide"><input name="specification" type="checkbox" />Meets all specifications</label>
      <button disabled={action.busy}>{rfq.latest_version ? 'Submit revision' : 'Submit sealed quote'}</button>
    </form>{result && <p role="status">{result}</p>}<ErrorNotice message={action.error} />
  </details>;
}

export function Sourcing({ session }: { session: Session }) {
  const supplier = session.roles.includes('supplier');
  const requester = session.roles.includes('requester');
  const { data,load,error,run } = useSource<Rfq[]>(supplier ? '/rfqs/inbox' : '/rfqs');
  useEffect(() => { void run(load); }, [load]);
  return <>
    <section className="card"><h1>{supplier ? 'Supplier inbox' : 'Requests for quotation'}</h1>
      {!data && !error && <p role="status">Loading requests…</p>}
      {data?.length === 0 && <p>{supplier ? 'No invitations yet.' : 'No RFQs yet.'}</p>}
      <ErrorNotice message={error} />
    </section>
    {requester && !supplier && <Draft session={session} refresh={load} />}
    {data?.map(rfq => <section className="card" key={rfq.id}>
      <h2>{rfq.title}</h2><p className="muted">{rfq.reference} · {rfq.quantity} pieces</p>
      <p>Answer by {date(rfq.answer_by)}. Required by {date(rfq.required_by)}.</p>
      <ul>{rfq.attributes.map(a => <li key={a.name}>{a.name} · {a.value}</li>)}</ul>
      {rfq.deliveries && <ul>{rfq.deliveries.map((d,i) => <li key={i}>{d.destination} · {d.quantity} pieces</li>)}</ul>}
      {supplier && rfq.latest_version && <p>Latest submitted version {rfq.latest_version}</p>}
      {supplier && <QuoteForm rfq={rfq} session={session} refresh={load} />}
      {!supplier && rfq.sent_at && <p><a href={'/rfqs/' + rfq.id + '/comparison'}>Open comparison</a></p>}
      {(supplier || rfq.sent_at) && <Questions rfq={rfq} session={session} supplier={supplier} />}
      {requester && !supplier && !rfq.sent_at && <Invitation rfq={rfq} session={session} refresh={load} />}
    </section>)}
  </>;
}
