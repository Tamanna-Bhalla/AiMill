import { useEffect,useState } from 'react';
import { CatalogueOperations } from './catalogue-review.js';
import { MerchantReviews } from './merchant-settings.js';
import { api,ErrorNotice,rupees,useAction,type Session } from './shared.js';

const tabs=[
  ['merchants','Merchants'],['catalogue','Product joins'],['agents','Agents'],
  ['disputes','Disputes'],['history','History'],
] as const;
const time=(stamp:string)=>new Date(stamp).toLocaleString('en-IN');

function useOpsData<T>(tab:string) {
  const action=useAction(),[data,setData]=useState<T>();
  const base='/ops/'+tab;
  const refresh=async()=>setData(await api<T>(base));
  useEffect(()=>{void action.run(refresh);},[base]);
  return {action,data,base,refresh};
}

type Agent={agent_key:string|null;profile_id:string|null;name:string;developer:string|null;profiles:number;
  active_profiles:number;calls:number;refusals:number;stopped_at:string|null};
function AgentOperations({session}:{session:Session}) {
  const {action,data,base,refresh}=useOpsData<{agents:Agent[]}>('agents');
  const [notice,setNotice]=useState('');
  return <section className="card"><h1>Agents</h1>
    {!data && !action.error && <p role="status">Loading agents…</p>}
    {data?.agents.length===0 && <p>No agent connections yet.</p>}
    {data?.agents.map(agent=><article className="order" key={agent.agent_key ?? agent.profile_id}>
      <h2>{agent.name}</h2>{agent.developer && <p>Developed by {agent.developer}</p>}
      <p>{agent.active_profiles} active of {agent.profiles} connections · {agent.calls} calls and {agent.refusals} refusals in the last 24 hours</p>
      {agent.stopped_at ? <p>Stopped {time(agent.stopped_at)}</p> : <form onSubmit={event=>{
        event.preventDefault();
        const form=new FormData(event.currentTarget);
        const target=agent.agent_key ? {agent_key:agent.agent_key} : {profile_id:agent.profile_id};
        void action.run(async()=>{
          setNotice('');
          const result=await api<{stopped_profiles:number}>(base+'/stop',{...target,note:form.get('note')},session);
          setNotice(`${agent.name} stopped. ${result.stopped_profiles} connections ended.`);
          await refresh();
        });
      }}>
        <label>Stop reason<textarea name="note" required maxLength={2000} /></label>
        <button disabled={action.busy}>Stop agent</button>
      </form>}
    </article>)}
    {notice && <p role="status">{notice}</p>}<ErrorNotice message={action.error} />
  </section>;
}

type Dispute={id:string;order_id:string;message:string;created_at:string;resolved_at:string|null;resolution_note:string|null};
type PaymentException={event_id:string;quote_id:string;expected_paise:number;received_paise:number;detected_at:string};
function Disputes({session}:{session:Session}) {
  const {action,data,base,refresh}=useOpsData<{disputes:Dispute[];payment_exceptions:PaymentException[]}>('disputes');
  return <section className="card"><h1>Disputes</h1>
    {!data && !action.error && <p role="status">Loading disputes…</p>}
    {data?.disputes.length===0 && data.payment_exceptions.length===0 && <p>No order help or payment review requests.</p>}
    {data?.payment_exceptions.map(event=><article className="order" key={event.event_id}>
      <h2>Review payment amount</h2><p>Quote {event.quote_id} · {time(event.detected_at)}</p>
      <p>Approved {rupees(event.expected_paise)} · received {rupees(event.received_paise)}</p>
    </article>)}
    {data?.disputes.map(dispute=><article className="order" key={dispute.id}>
      <h2>Order {dispute.order_id}</h2><p>{time(dispute.created_at)}</p><p>{dispute.message}</p>
      {dispute.resolved_at ? <p>Resolved {time(dispute.resolved_at)} · {dispute.resolution_note}</p> :
        <form onSubmit={event=>{
          event.preventDefault();
          const form=new FormData(event.currentTarget);
          void action.run(async()=>{
            await api(base+'/'+dispute.id+'/resolve',{note:form.get('note')},session);
            await refresh();
          });
        }}>
          <label>Resolution note<textarea name="note" required maxLength={2000} /></label>
          <button disabled={action.busy}>Resolve dispute</button>
        </form>}
    </article>)}
    <ErrorNotice message={action.error} />
  </section>;
}

const actionLabels:Record<string,string>={
  'ops.agent.stop':'Stopped agent','ops.merchant.pause':'Paused storefront','ops.merchant.restore':'Restored storefront',
  'ops.dispute.resolve':'Resolved dispute','merchant.review.approve':'Approved merchant','merchant.review.return':'Returned application',
  'catalogue.join':'Joined offers','catalogue.separate':'Kept product separate',
  'catalogue.correction.approve':'Approved product correction','catalogue.correction.reject':'Rejected product correction',
  'payment.amount_mismatch':'Flagged a payment amount mismatch',
};
function History() {
  const {action,data}=useOpsData<{events:{id:string;action:string;note:string|null;occurred_at:string;actor_name:string}[]}>('history');
  return <section className="card"><h1>History</h1>
    {!data && !action.error && <p role="status">Loading history…</p>}
    {data?.events.length===0 && <p>No operations decisions yet.</p>}
    {data?.events.map(event=><article className="order" key={event.id}>
      <h2>{actionLabels[event.action] ?? event.action}</h2><p>{event.actor_name} · {time(event.occurred_at)}</p>
      {event.note && <p>{event.note}</p>}
    </article>)}
    <ErrorNotice message={action.error} />
  </section>;
}

export function Operations({pathname,session}:{pathname:string;session:Session}) {
  const route=pathname==='/operations/catalogue' ? 'catalogue' : pathname.split('/')[2];
  const current=tabs.find(([tab])=>tab===route)?.[0] ?? 'merchants';
  const pages={
    merchants:<MerchantReviews session={session} />,catalogue:<CatalogueOperations session={session} />,
    agents:<AgentOperations session={session} />,disputes:<Disputes session={session} />,history:<History />,
  };
  return <>
    <nav aria-label="Operations" className="actions card">
      {tabs.map(([tab,label])=><a key={tab} href={'/ops/'+tab} aria-current={tab===current?'page':undefined}>{label}</a>)}
    </nav>
    {pages[current]}
  </>;
}
