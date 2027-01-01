
import { useEffect,useState,type FormEvent } from 'react';
import { api,ErrorNotice,rupees,useAction,type Session } from './shared.js';
import { EmptyState, ErrorState, Skeleton, Toast } from './ui.js';
import { orderTime } from './orders.js';

const labels: Record<string,string> = {
  damaged:'Arrived damaged',wrong_item:'Wrong item',missing_parts:'Missing parts',defective:'Defective item',changed_mind:'Changed my mind',
  requested:'Refund requested',sent_to_partner:'Refund sent to the payment partner',completed:'Refund completed',
  review:'Waiting for merchant review',approved:'Approved',rejected:'Declined',replacement_sent:'Replacement sent',closed:'Closed',
};

export type RefundStatus = { id:string; state:string; amount_paise:number };
type Return = { id: string; order_id: string; title: string; quantity: number; reason: string; solution: string;
  status: string; refund?: RefundStatus | null; merchant_note: string | null; replacement_tracking: string | null; photo_attached?: boolean; photo_url?: string | null };
type BuyerReturns = { returns:Return[]; deadline:string|null; can_request:boolean };

function ReturnSummary({ item }: { item: Return }) {
  return <>
    <p>{item.quantity} × {labels[item.reason]} · {item.solution}</p>
    <p><strong>{labels[item.status] ?? item.status}</strong>{item.merchant_note && ' · '+item.merchant_note}</p>
    {item.refund && <p>{item.refund.state==='approved' ? 'Refund approved' : labels[item.refund.state]} · {rupees(item.refund.amount_paise)}</p>}
    {item.replacement_tracking && <p>Replacement tracking {item.replacement_tracking}</p>}
  </>;
}

export function OrderReturns({ id,quantity,session }: { id:string; quantity:number; session:Session }) {
  const [data,setData] = useState<BuyerReturns>();
  const [notice,setNotice] = useState('');
  const [photo,setPhoto] = useState<File>();
  const [preview,setPreview] = useState('');
  const action=useAction();
  const base='/orders/'+id+'/returns';
  async function refresh() { setData(await api<BuyerReturns>(base)); }
  useEffect(() => { void action.run(refresh); },[base]);
  useEffect(() => {
    setPreview('');
    if (!photo || !['image/jpeg', 'image/png'].includes(photo.type) || photo.size > 2 * 1024 * 1024) return;
    let current = true;
    const reader = new FileReader();
    reader.onload = () => { if (current && typeof reader.result === 'string') setPreview(reader.result); };
    reader.readAsDataURL(photo);
    return () => { current = false; };
  }, [photo]);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element=event.currentTarget;
    const form=new FormData(element);
    void action.run(async () => {
      const file=form.get('photo');
      let photoId:string|undefined;
      if (file instanceof File && file.size) {
        const response=await fetch('/api/v1'+base+'/photo',{method:'POST',headers:{
          'x-csrf-token':session.csrf_token,'content-type':'application/octet-stream',
        },body:file});
        const result=await response.json();
        if (!response.ok) throw new Error(result.error?.message ?? 'Photo upload failed.');
        photoId=result.id;
      }
      await api(base,{quantity:Number(form.get('quantity')),reason:form.get('reason'),solution:form.get('solution'),
        unopened:form.get('unopened')==='on',...(photoId && {photo_id:photoId})},session);
      element.reset();
      setPhoto(undefined);
      setNotice('Return requested.');
      await refresh();
    });
  }
  return <section id="return" className="activity">
    <h2>Returns</h2>
    {!data && !action.error && <Skeleton label="Loading returns…" />}
    {data?.returns.length===0 && <EmptyState title="No returns for this order yet." />}
    {data?.returns.map(item => <article className="order" key={item.id}><ReturnSummary item={item} />{item.status==='approved' && item.solution==='refund' && !item.refund && <button disabled={action.busy} onClick={() => void action.run(async () => { await api(base+'/'+item.id+'/refund',{},session); await refresh(); })}>Request refund</button>}</article>)}
    {data?.can_request && <details><summary>Start a return</summary>
      {data.deadline && <p>Request by {orderTime(data.deadline)}</p>}
      <form className="feed-form" onSubmit={submit}>
        <label>Pieces to return<input name="quantity" type="number" min="1" max={quantity} defaultValue="1" required /></label>
        <label>Reason<select name="reason">{['damaged','wrong_item','missing_parts','changed_mind','defective'].map(reason =>
          <option key={reason} value={reason}>{labels[reason]}</option>)}</select></label>
        <label>Solution<select name="solution"><option value="replace">Replace</option><option value="refund">Refund</option>
          <option value="repair">Repair</option></select></label>
        <label>Photo (JPG or PNG, up to 2 MiB)<input name="photo" type="file" accept="image/jpeg,image/png"
          onChange={event => setPhoto(event.currentTarget.files?.[0])} /></label>
        {preview && <figure className="feed-wide photo-preview"><img className="product-photo" src={preview} alt="Selected return photo" />
          <figcaption>{photo?.name}</figcaption></figure>}
        <label className="checkbox"><input name="unopened" type="checkbox" />The item is unopened</label>
        <button disabled={action.busy}>Request return</button>
      </form>
    </details>}
    {data && !data.can_request && <p>The seven-day return window has ended.</p>}
    {notice && <Toast>{notice}</Toast>}<ErrorState message={action.error} retry={!data ? () => void action.run(refresh) : undefined} />
  </section>;
}

export function MerchantReturns({ session }: { session:Session }) {
  const [data,setData] = useState<Return[]>();
  const action=useAction();
  const base='/merchant/returns';
  const refresh=async () => setData((await api<{returns:Return[]}>(base)).returns);
  useEffect(() => { void action.run(refresh); },[]);
  function change(event: FormEvent<HTMLFormElement>,item:Return) {
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    const choice=(event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
    if (!choice) return;
    const tracking=String(form.get('tracking') ?? '').trim();
    const note=String(form.get('note') ?? '').trim();
    void action.run(async () => {
      await api(base+'/'+item.id+'/decision',{action:choice,...(note && {note}),...(tracking && {tracking_number:tracking})},session);
      await refresh();
    });
  }
  return <section className="card">
    <h1>Order returns</h1><p><a href="/orders">Merchant orders</a></p>
    {!data && !action.error && <p role="status">Loading returns…</p>}
    {data?.length===0 && <p>No returns waiting.</p>}
    {data?.map(item => <article className="order" key={item.id}>
      <h2>{item.title}</h2><ReturnSummary item={item} />
      {item.photo_url ? <p><a href={item.photo_url} rel="noreferrer">Download evidence photo</a></p> :
        item.photo_attached && <p>Evidence photo attached.</p>}
      {item.refund && ['requested','approved'].includes(item.refund.state) && <button disabled={action.busy} onClick={() => void action.run(async () => {
        await api('/merchant/refunds/'+item.refund!.id+'/action',{action:item.refund!.state==='requested' ? 'approve' : 'send'},session);
        await refresh();
      })}>{item.refund.state==='requested' ? 'Approve refund' : 'Send refund to partner'}</button>}
      {['review','approved','replacement_sent'].includes(item.status) && <form onSubmit={event=>change(event,item)}>
        {item.status==='review' && <>
          <label>Decision note<textarea name="note" maxLength={2000} /></label>
          <div className="actions"><button value="approve" disabled={action.busy}>Approve return</button>
            <button value="reject" className="secondary" disabled={action.busy}>Decline return</button></div>
        </>}
        {item.status==='approved' && item.solution==='replace' && <>
          <label>Replacement tracking number<input name="tracking" required maxLength={80} /></label>
          <button value="send_replacement" disabled={action.busy}>Send replacement</button>
        </>}
        {(item.status==='replacement_sent' || (item.status==='approved' && item.solution==='repair')) &&
          <button value="close" disabled={action.busy}>Complete return</button>}
      </form>}
    </article>)}
    <ErrorNotice message={action.error} />
  </section>;
}
