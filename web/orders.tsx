
import { useEffect, useState } from 'react';
import { api, ErrorNotice, rupees, useAction, type Session } from './shared.js';

export type Order = { id: string; title: string; quantity: number; total_paise: number; arrival_date: string; status: string;
  refunds: {id:string;state:string;amount_paise:number}[]; accept_by: string; help_count: number; buyer_notice: string | null; shipment: { tracking_number: string; state: string; quiet_at: string | null } | null };
export const orderTime = (stamp: string) => new Intl.DateTimeFormat('en-IN',{
  timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short',
}).format(new Date(stamp)) + ' IST';

type Rating = { score_date:string; orders:number; cancelled:number; late:number; score:number|null };

export function Orders({ merchant,session }: { merchant: boolean; session: Session }) {
  const [orders,setOrders] = useState<Order[]>();
  const [notice,setNotice] = useState('');
  const [reliability,setReliability] = useState<{ current: Rating | null; history: Rating[] }>();
  const scoreLoad = useAction();
  const action = useAction();
  const base = merchant ? '/merchant/orders' : '/orders';
  async function refresh() { setOrders((await api<{ orders: Order[] }>(base)).orders); }
  useEffect(() => { void action.run(refresh); },[base]);
  useEffect(() => {
    if (merchant) void scoreLoad.run(async () => setReliability(await api('/merchant/reliability')));
  },[merchant]);
  return <section className="card">
    <h1>{merchant ? 'Merchant orders' : 'Your orders'}</h1>
    {merchant && <p><a href="/merchant/returns">Open returns</a> · <a href="/api/v1/merchant/orders.csv">Export orders CSV</a></p>}
    {merchant && orders && <div className="agent-grid">
      <article className="card"><h2>Awaiting acceptance</h2><p>{orders.filter(order => order.status==='placed').length} orders</p></article>
      <article className="card"><h2>Ready to pack</h2><p>{orders.filter(order => order.status==='accepted').length} orders</p></article>
      <article className="card"><h2>Tracking needs attention</h2><p>{orders.filter(order => order.shipment?.quiet_at).length} orders</p></article>
    </div>}
    {merchant && <section className="activity">
      <h2>Merchant reliability</h2>
      {!reliability && !scoreLoad.error && <p role="status">Loading reliability…</p>}
      {reliability && <>
        <p><strong>{reliability.current?.score == null ? 'New seller' : reliability.current.score + '/100'}</strong></p>
        <p>Score starts at 100. Each cancellation percentage point subtracts 3, and each late-delivery percentage point subtracts 2.</p>
        {reliability.current && <p>{reliability.current.orders} orders · {reliability.current.cancelled} cancelled · {reliability.current.late} delivered late</p>}
        {!!reliability.history.length && <details><summary>Daily score history</summary>
          <ul>{reliability.history.map(row => <li key={row.score_date}>{row.score_date} · {row.score ?? 'New seller'}</li>)}</ul>
        </details>}
      </>}
      <ErrorNotice message={scoreLoad.error} />
    </section>}
    {notice && <p role="status">{notice}</p>}
    <ErrorNotice message={action.error} />
    {!orders && !action.error && <p role="status">Loading orders…</p>}
    {orders?.length===0 && <p>No orders yet.</p>}
    {orders?.map(order => <article className="order" key={order.id}>
      <h2>{merchant ? order.title : <a href={'/orders/'+order.id}>{order.title}</a>}</h2>
      <p>{order.quantity} × item · {rupees(order.total_paise)} · <span className="status">{order.status}</span></p>
      <p>Promised {order.arrival_date}</p>
      {merchant && order.status==='cancelled' && order.refunds.filter(refund=>refund.state==='approved').map(refund =>
        <button key={refund.id} disabled={action.busy} onClick={() => void action.run(async () => {
          await api('/merchant/refunds/'+refund.id+'/action',{action:'send'},session); await refresh();
        })}>Send cancellation refund</button>)}
      {!merchant && order.buyer_notice && <p className="change-notice">{order.buyer_notice}</p>}
      {merchant && order.status==='placed' && <>
        <p>Accept by {orderTime(order.accept_by)}</p>
        <button disabled={action.busy} onClick={() => void action.run(async () => {
          await api(base + '/' + order.id + '/accept',{},session);
          setNotice('Order accepted. It is ready to pack.');
          await refresh();
        })}>Accept</button>
      </>}
      {merchant && order.status==='accepted' && <button disabled={action.busy} onClick={() => void action.run(async () => {
        await api(base + '/' + order.id + '/pack',{},session); await refresh();
      })}>Pack</button>}
      {merchant && order.status==='packed' && <form onSubmit={event => {
        event.preventDefault();
        const tracking_number = new FormData(event.currentTarget).get('tracking');
        void action.run(async () => { await api(base + '/' + order.id + '/ship',{tracking_number},session); await refresh(); });
      }}>
        <label>Tracking number<input name="tracking" required maxLength={80} /></label>
        <button disabled={action.busy}>Mark sent</button>
      </form>}
      {merchant && order.help_count > 0 && <p className="change-notice">{order.help_count} buyer help requests</p>} {order.shipment && <p>Tracking {order.shipment.tracking_number} · {order.shipment.state.replaceAll('_',' ')}</p>}
      {merchant && order.shipment?.quiet_at && <p className="change-notice">Check this shipment. No tracking update for three days.</p>}
      {merchant && order.shipment && <details><summary>Add simulator tracking event</summary>
        <form onSubmit={event => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void action.run(async () => {
            await api(base + '/' + order.id + '/shipment-events',{
              status:form.get('status'),event_at:new Date(String(form.get('time'))).toISOString(),
            },session);
            await refresh();
          });
        }}>
          <label>Tracking status<select name="status">
            <option value="IN_TRANSIT">On the way</option><option value="OUT_FOR_DELIVERY">Out for delivery</option>
            <option value="DELIVERED">Delivered</option><option value="EXCEPTION">Delivery exception</option>
          </select></label>
          <label>Event time (local)<input name="time" type="datetime-local" required /></label>
          <button disabled={action.busy}>Record tracking update</button>
        </form>
      </details>}
    </article>)}
  </section>;
}
