
import { useEffect, useState, type FormEvent } from 'react';
import type { ComparedOffer } from '../src/sourcing-comparison.js';
import { api, ErrorNotice, rupees, useAction, type Session } from './shared.js';
import { Badge, EmptyState, ErrorState, Skeleton, Toast } from './ui.js';

type Approval = {
  id: string; rfq_id: string; requester_id: string; requester: string; reference: string; title: string;
  quote_snapshot: ComparedOffer; reason: string; exception_reason: string | null; status: string; comment: string | null;
  total_paise: number; review: { quote_count: number; split: boolean; aggregated_paise: number; highest_score: boolean };
};
type ApprovalList = { approvals: Approval[]; budget_left_paise: number; approval_limit_paise: number };
type ApprovalMessage = { id: string; author: string; message: string };
type PurchaseOrder = { id: string; number: string; accepted_terms: ComparedOffer; requester_id: string; buyer?: string };
type Receipt = { id: string; accepted: number; rejected: number; rejection_reason: string | null };
type OrderDetails = PurchaseOrder & { receipts: Receipt[]; match: {
  ordered: number; accepted: number; rejected: number; received: number; invoice: number | null;
  difference_pieces: number | null; difference_paise: number | null; accepted_goods_paise: number; freight_paise: number;
  payable_paise: number | null;
} };

export function CompanyApprovals({ session }: { session: Session }) {
  const [data,setData] = useState<ApprovalList>();
  const [openOnly,setOpenOnly] = useState(true);
  const [requester,setRequester] = useState('');
  const [notice,setNotice] = useState('');
  const action = useAction();
  const refresh = async () => setData(await api<ApprovalList>('/approvals'));
  useEffect(() => { void action.run(refresh); }, []);
  const approvals = data?.approvals.filter(a => (!openOnly || a.status === 'pending') &&
    (!requester || a.requester.toLowerCase().includes(requester.toLowerCase()))) ?? [];
  return <>
    <section className="card">
      <h1>Company approvals</h1>
      {data && <p>{rupees(data.budget_left_paise)} budget left for lighting</p>}
      <div className="actions">
        <label className="checkbox"><input type="checkbox" checked={openOnly} onChange={e => setOpenOnly(e.target.checked)} />Open only</label>
        <label>Requester<input type="search" value={requester} onChange={e => setRequester(e.target.value)} /></label>
      </div>
      {!data && !action.error && <Skeleton label="Loading approvals…" />}
      {data && !approvals.length && <EmptyState title="No purchase is waiting." />}
      {notice && <Toast>{notice}</Toast>}
      <ErrorState message={action.error} retry={() => void action.run(refresh)} />
    </section>
    {approvals.map(approval => <ApprovalCard key={approval.id} approval={approval} session={session}
      budget={data?.budget_left_paise ?? 0} limit={data?.approval_limit_paise ?? 0}
      onUpdate={async (order) => {
        if (order) setNotice(order.number + ' sent to ' + approval.quote_snapshot.supplier + '.');
        await refresh();
      }} />)}
  </>;
}

function ApprovalCard({ approval, session, budget, limit, onUpdate }: {
  approval: Approval; session: Session; budget: number; limit: number; onUpdate: (order?: PurchaseOrder) => Promise<void>;
}) {
  const [comment,setComment] = useState('');
  const [messages,setMessages] = useState<ApprovalMessage[]>();
  const [messageNotice,setMessageNotice] = useState('');
  const action = useAction();
  const own = approval.requester_id === session.user_id;
  const canReview = session.roles.includes('approver') && !own;
  const pending = approval.status === 'pending';
  const overLimit = approval.total_paise > limit;
  const path = '/approvals/' + approval.id;
  const read = async () => setMessages(await api<ApprovalMessage[]>(path + '/messages'));
  useEffect(() => { void action.run(read); }, [path]);
  function decide(choice: 'approve' | 'reject' | 'question' | 'reply') {
    void action.run(async () => {
      const result = await api<{ order?: PurchaseOrder }>(path + '/decision',{
        action: choice, ...(comment.trim() && { comment: comment.trim() }),
      },session);
      setComment('');
      if (choice === 'question' || choice === 'reply') {
        setMessageNotice('Message sent.');
        await read();
      } else await onUpdate(result.order);
    });
  }
  return <section className="card">
    <h2>{approval.reference} · {approval.title}</h2>
    <dl className="approval-summary">
      <div><dt>Requester</dt><dd>{approval.requester}</dd></div>
      <div><dt>Supplier</dt><dd>{approval.quote_snapshot.supplier}</dd></div>
      <div className="total"><dt>Total with GST</dt><dd>{rupees(approval.total_paise)}</dd></div>
      <div><dt>Budget remaining</dt><dd>{rupees(budget)}</dd></div>
    </dl>
    <p>{approval.reason}</p>{approval.exception_reason && <p>{approval.exception_reason}</p>}
    <p><a href={'/rfqs/' + approval.rfq_id + '/comparison'}>Open supplier comparison</a></p>
    <h3>Checks</h3>
    <ul className="checks">
      <li><Badge tone={approval.review.quote_count < 3 ? 'info' : 'success'}>{approval.review.quote_count} timely quotations{approval.review.quote_count < 3 ? ' · fewer than 3' : ''}</Badge></li>
      <li><Badge tone={approval.total_paise <= budget ? 'success' : 'warning'}>{approval.total_paise <= budget ? 'Within lighting budget' : 'Above remaining lighting budget'}</Badge></li>
      <li><Badge tone={approval.review.split ? 'warning' : 'success'}>{approval.review.split ? 'Related requests within 14 days total ' + rupees(approval.review.aggregated_paise) : 'No related request in the last 14 days'}</Badge></li>
      <li><Badge tone={approval.review.highest_score ? 'success' : 'info'}>{approval.review.highest_score ? 'Highest score' : 'Selected supplier does not have the highest score'}</Badge></li>
    </ul>
    {canReview && pending && overLimit && <p className="change-notice">This total is above your approval limit. The request remains open.</p>}
    {!pending && <p className="status">{approval.status} {approval.comment && '· ' + approval.comment}</p>}
    {!messages && !action.error && <p role="status">Loading decision messages…</p>}
    {messages?.map(m => <p key={m.id}><strong>{m.author}</strong> · {m.message}</p>)}
    {pending && (canReview || own) && <form onSubmit={event => event.preventDefault()}>
      <label>Comment<textarea value={comment} onChange={event => setComment(event.target.value)} maxLength={2000} /></label>
      <div className="actions">
        {canReview && <><button type="button" className="secondary" disabled={action.busy || !comment.trim()} onClick={() => decide('reject')}>Reject</button>
          <button type="button" className="secondary" disabled={action.busy || !comment.trim()} onClick={() => decide('question')}>Ask a question</button>
          <button type="button" disabled={action.busy || overLimit} onClick={() => decide('approve')}>Approve</button></>}
        {own && <button type="button" className="secondary" disabled={action.busy || !comment.trim()} onClick={() => decide('reply')}>Send reply</button>}
      </div>
    </form>}
    {messageNotice && <p role="status">{messageNotice}</p>}<ErrorNotice message={action.error} />
  </section>;
}

export function SourcingOrders({ session }: { session: Session }) {
  const [orders,setOrders] = useState<PurchaseOrder[]>();
  const action = useAction();
  const supplier = session.roles.includes('supplier');
  useEffect(() => { void action.run(async () => setOrders(await api<PurchaseOrder[]>('/sourcing/orders' + (supplier ? '/supplier' : '')))); }, [supplier]);
  return <section className="card"><h1>Purchase orders</h1>
    {!orders && !action.error && <p role="status">Loading purchase orders…</p>}
    {orders?.length === 0 && <p>No purchase orders yet.</p>}
    {orders?.map(order => <article className="order" key={order.id}>
      <h2>{supplier ? order.number : <a href={'/purchase-orders/' + order.id}>{order.number}</a>}</h2>
      <p>{supplier ? order.buyer : order.accepted_terms.supplier} · version {order.accepted_terms.version}</p>
      <p>{order.accepted_terms.quantity} pieces · {rupees(order.accepted_terms.total_paise)} including GST</p>
    </article>)}
    <ErrorNotice message={action.error} />
  </section>;
}

export function Receiving({ id,session }: { id: string; session: Session }) {
  const [order,setOrder] = useState<OrderDetails>();
  const [notice,setNotice] = useState('');
  const action = useAction();
  const path = '/sourcing/orders/' + id;
  useEffect(() => { void action.run(async () => setOrder(await api<OrderDetails>(path))); },[path]);
  function record(event: FormEvent<HTMLFormElement>, kind: 'receipts' | 'invoice') {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    const reason = String(form.get('reason') ?? '').trim();
    const payload = kind === 'receipts' ? { accepted: Number(form.get('accepted')),rejected: Number(form.get('rejected')),
      ...(reason && { rejection_reason: reason }) } : { quantity: Number(form.get('quantity')) };
    void action.run(async () => {
      setOrder(await api<OrderDetails>(path + '/' + kind,payload,session));
      setNotice(kind === 'receipts' ? 'Receipt recorded.' : 'Invoice recorded.');
      element.reset();
    });
  }
  const match = order?.match;
  const canReceive = order?.requester_id === session.user_id && session.roles.includes('requester');
  return <section className="card"><p><a href="/purchase-orders">Purchase orders</a></p>
    <h1>{order?.number ?? 'Goods receipt'}</h1>
    {!order && !action.error && <p role="status">Loading purchase order…</p>}
    {order && match && <>
      <p>{order.accepted_terms.supplier} · accepted quotation version {order.accepted_terms.version}</p>
      <h2>Three-way match</h2>
      <dl>
        <div><dt>Ordered</dt><dd>{match.ordered}</dd></div><div><dt>Accepted</dt><dd>{match.accepted}</dd></div>
        <div><dt>Rejected</dt><dd>{match.rejected}</dd></div><div><dt>Invoiced</dt><dd>{match.invoice ?? 'Awaiting invoice'}</dd></div>
        {match.difference_pieces !== null && match.difference_paise !== null && <>
          <div><dt>Difference</dt><dd>{match.difference_pieces} pieces · {rupees(match.difference_paise)}</dd></div>
          <div><dt>Accepted goods</dt><dd>{rupees(match.accepted_goods_paise)}</dd></div>
          <div><dt>Freight</dt><dd>{rupees(match.freight_paise)}</dd></div>
        </>}
        {match.payable_paise !== null && <div><dt>Payable before GST</dt><dd>{rupees(match.payable_paise)}</dd></div>}
      </dl>
      <h2>Goods receipts</h2>
      {order.receipts.length === 0 && <p>No deliveries received yet.</p>}
      {order.receipts.map(r => <p key={r.id}>{r.accepted} accepted · {r.rejected} rejected
        {r.rejection_reason && ' · ' + r.rejection_reason}</p>)}
      {canReceive && match.received < match.ordered && <form className="feed-form" onSubmit={event => record(event,'receipts')}>
        <label>Accepted pieces<input name="accepted" type="number" min="0" required /></label>
        <label>Rejected pieces<input name="rejected" type="number" min="0" defaultValue="0" required /></label>
        <label className="feed-wide">Rejection reason<input name="reason" maxLength={2000} /></label>
        <button disabled={action.busy}>Record receipt</button>
      </form>}
      {canReceive && match.invoice === null && <form onSubmit={event => record(event,'invoice')}>
        <label>Invoiced pieces<input name="quantity" type="number" min="1" required /></label>
        <button disabled={action.busy}>Record invoice</button>
      </form>}
    </>}
    {notice && <p role="status">{notice}</p>}<ErrorNotice message={action.error} />
  </section>;
}
