
import { useEffect, useState } from 'react';
import { api,rupees,useAction,type Session } from './shared.js';
import { Badge, ErrorState, Skeleton, Toast } from './ui.js';
import { orderTime,type Order } from './orders.js';
import { OrderReturns,type RefundStatus } from './order-returns.js';

type TrackingEvent = { id: string; state: string; event_at: string };
export type OrderDetailData = Order & { next_step: string; refunds: RefundStatus[]; events: TrackingEvent[]; can_cancel: boolean; can_return: boolean };
const journey = ['Ordered', 'Packed', 'On the way', 'Delivered'];
const stage: Record<string, number> = { placed: 0, accepted: 0, packed: 1, shipped: 2, delivered: 3 };

export function OrderDetail({ id,session }: { id: string; session: Session }) {
  const [order,setOrder] = useState<OrderDetailData>();
  const [notice,setNotice] = useState('');
  const [help,setHelp] = useState(false);
  const action = useAction();
  const base = '/orders/'+id;
  async function refresh() { setOrder(await api<OrderDetailData>(base)); }
  useEffect(() => { void action.run(refresh); },[base]);
  return <section className="card">
    <p><a href="/orders">Your orders</a></p>
    <h1>{order?.title ?? 'Order details'}</h1>
    {!order && !action.error && <Skeleton label="Loading order…" />}
    {order && <>
      <p>{rupees(order.total_paise)} · {order.quantity} pieces · <span className="status">{order.status}</span></p>
      <div className="info-note"><strong>{order.next_step}</strong><p>Promised {order.arrival_date}</p></div>
      {order.status in stage && <section aria-label="Delivery progress"><h2>Delivery progress</h2>
        <ol className="timeline">{journey.map((step, index) => <li key={step} aria-current={stage[order.status] === index ? 'step' : undefined}>
          {step}{' '}<Badge tone={index < stage[order.status] ? 'success' : index === stage[order.status] ? 'info' : 'neutral'}>
            {index < stage[order.status] ? 'Complete' : index === stage[order.status] ? 'Current' : 'Upcoming'}</Badge>
        </li>)}</ol>
      </section>}
      {order.status==='cancelled' && order.refunds.map(refund => <p key={refund.id}>Refund {refund.state.replaceAll('_',' ')} · {rupees(refund.amount_paise)}</p>)}
      {order.buyer_notice && <p className="change-notice">{order.buyer_notice}</p>}
      {order.shipment && <section>
        <h2>Tracking {order.shipment.tracking_number}</h2>
        {order.events.length > 0 ? <ol className="timeline">{order.events.map(event => <li key={event.id}>
          <span className="status">{event.state.replaceAll('_',' ')}</span> <time dateTime={event.event_at}>{orderTime(event.event_at)}</time>
        </li>)}</ol> : <p>No tracking events yet.</p>}
      </section>}
      <div className="actions">
        {order.can_cancel && <button className="secondary" disabled={action.busy} onClick={() => void action.run(async () => {
          await api(base+'/cancel',{},session); await refresh(); setNotice('Order cancelled.');
        })}>Cancel order</button>}
        <button className="secondary" aria-expanded={help} onClick={() => setHelp(!help)}>I need help with this order</button>
      </div>
      {help && <form onSubmit={event => {
        event.preventDefault();
        const message = new FormData(event.currentTarget).get('message');
        void action.run(async () => {
          await api(base+'/help',{message},session);
          setHelp(false); setNotice('Your message was sent to the merchant.');
        });
      }}><label>What happened?<textarea name="message" required maxLength={2000} /></label>
        <button disabled={action.busy}>Send help request</button></form>}
      {order.can_return && <OrderReturns id={id} quantity={order.quantity} session={session} />}
    </>}
    {notice && <Toast>{notice}</Toast>}
    <ErrorState message={action.error} retry={!order ? () => void action.run(refresh) : undefined} />
  </section>;
}
