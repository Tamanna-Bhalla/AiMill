import { useEffect,useState } from 'react';
import { CatalogueOperations } from './catalogue-review.js';
import { MerchantReviews } from './merchant-settings.js';
import { api,ErrorNotice,rupees,useAction,type Session } from './shared.js';
import { Badge, Button, EmptyState, ErrorState, Modal, Skeleton, Table, Toast, WorkspaceMenu } from './ui.js';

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
  const [targetAgent,setTargetAgent]=useState<Agent>();
  return <section className="card"><h1>Agents</h1>
    {!data && !action.error && <Skeleton label="Loading agents…" />}
    {data?.agents.length===0 && <EmptyState title="No agent connections yet." />}
    {data && data.agents.length > 0 && <Table label="Agent calls in the last 24 hours"><thead><tr>
      <th scope="col">Agent</th><th scope="col">Connections</th><th scope="col">Refusals in the last 24 hours</th><th scope="col">Action</th>
    </tr></thead><tbody>{data.agents.map(agent => <tr key={agent.agent_key ?? agent.profile_id}>
      <th scope="row">{agent.name}{agent.developer && <p className="muted">{agent.developer}</p>}</th>
      <td>{agent.active_profiles} active of {agent.profiles}</td>
      <td>{agent.calls ? <><Badge tone={agent.refusals ? 'danger' : 'neutral'}>{Math.round(agent.refusals / agent.calls * 100)}% refused</Badge>
        <meter aria-label="Refused calls" className="refusal-meter" min={0} max={agent.calls} value={agent.refusals} />
        <small>{agent.refusals} of {agent.calls} calls</small></> : <Badge>No calls</Badge>}</td>
      <td>{agent.stopped_at ? <Badge>Stopped {time(agent.stopped_at)}</Badge> : <Button tone="danger" onClick={() => setTargetAgent(agent)}>Stop agent</Button>}</td>
    </tr>)}</tbody></Table>}
    {targetAgent && <Modal title={'Stop ' + targetAgent.name} onClose={() => setTargetAgent(undefined)}>
      <p>Active connections to this agent will end.</p>
      <form onSubmit={event=>{
        event.preventDefault();
        const form=new FormData(event.currentTarget);
        const target=targetAgent.agent_key ? {agent_key:targetAgent.agent_key} : {profile_id:targetAgent.profile_id};
        void action.run(async()=>{
          setNotice('');
          const result=await api<{stopped_profiles:number}>(base+'/stop',{...target,note:form.get('note')},session);
          setNotice(`${targetAgent.name} stopped. ${result.stopped_profiles} connections ended.`);
          setTargetAgent(undefined);
          await refresh();
        });
      }}>
        <label>Stop reason<textarea autoFocus name="note" required maxLength={2000} /></label>
        <ErrorNotice message={action.error} />
        <Button tone="danger" disabled={action.busy}>Stop agent</Button>
      </form>
    </Modal>}
    {notice && <Toast>{notice}</Toast>}
    {!targetAgent && <ErrorState message={action.error} retry={!data ? () => void action.run(refresh) : undefined} />}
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
  return <div className="ops-workspace">
    <WorkspaceMenu label="Operations" dark>
      {tabs.map(([tab,label])=><a key={tab} href={'/ops/'+tab} aria-current={tab===current?'page':undefined}>{label}</a>)}
    </WorkspaceMenu>
    {pages[current]}
  </div>;
}
