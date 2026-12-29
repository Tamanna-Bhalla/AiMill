
import { useEffect, useState } from 'react';
import { api, ErrorNotice, rupees, useAction, type Session } from './shared.js';

export type Order = { id: string; title: string; quantity: number; total_paise: number; arrival_date: string; status: string;
  accept_by: string; buyer_notice: string | null };
export const orderTime = (stamp: string) => new Intl.DateTimeFormat('en-IN',{
  timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short',
}).format(new Date(stamp)) + ' IST';

export function Orders({ merchant,session }: { merchant: boolean; session: Session }) {
  const [orders,setOrders] = useState<Order[]>();
  const [notice,setNotice] = useState('');
  const action = useAction();
  const base = merchant ? '/merchant/orders' : '/orders';
  async function refresh() { setOrders((await api<{ orders: Order[] }>(base)).orders); }
  useEffect(() => { void action.run(refresh); },[base]);
  return <section className="card">
    <h1>{merchant ? 'Merchant orders' : 'Your orders'}</h1>
    {merchant && orders && <div className="agent-grid">
      <article className="card"><h2>Awaiting acceptance</h2><p>{orders.filter(order => order.status==='placed').length} orders</p></article>
      <article className="card"><h2>Ready to pack</h2><p>{orders.filter(order => order.status==='accepted').length} orders</p></article>
    </div>}
    {notice && <p role="status">{notice}</p>}
    <ErrorNotice message={action.error} />
    {!orders && !action.error && <p role="status">Loading orders…</p>}
    {orders?.length===0 && <p>No orders yet.</p>}
    {orders?.map(order => <article className="order" key={order.id}>
      <h2>{order.title}</h2>
      <p>{order.quantity} × item · {rupees(order.total_paise)} · <span className="status">{order.status}</span></p>
      <p>Promised {order.arrival_date}</p>
      {!merchant && order.buyer_notice && <p className="change-notice">{order.buyer_notice}</p>}
      {merchant && order.status==='placed' && <>
        <p>Accept by {orderTime(order.accept_by)}</p>
        <button disabled={action.busy} onClick={() => void action.run(async () => {
          await api(base + '/' + order.id + '/accept',{},session);
          setNotice('Order accepted. It is ready to pack.');
          await refresh();
        })}>Accept</button>
      </>}
    </article>)}
  </section>;
}
