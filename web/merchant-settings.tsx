
import { useEffect,useState,type FormEvent } from 'react';
import { api,ErrorNotice,useAction,type Session } from './shared.js';

type Rules = {pin_min:string;pin_max:string;days:number;charge_paise:number;free_from_paise:number|null;return_policy:string;return_cost_paise:number};
type Profile = {organization_id:string;state:string;legal_name:string|null;trade_name:string;gstin:string|null;shop_address:string|null;
  pin:string|null;verified_email_at:string|null;verified_phone_at:string|null;delivery:Rules|null;review_note:string|null;review_flags:string[];
  operator_paused_at:string|null};
type Document = {id:string;content_type:string};
const value=(form:FormData,name:string)=>String(form.get(name) ?? '');
const rupees=(form:FormData,name:string)=>Math.round(Number(form.get(name))*100);

export function MerchantRegistration() {
  const action=useAction(),[created,setCreated]=useState(false);
  function register(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    void action.run(async ()=>{
      await api('/auth/merchant-register',Object.fromEntries(form));
      setCreated(true);
    });
  }
  return <section className="card narrow"><h1>Register a merchant</h1>
    {created ? <p>Account created. <a href="/merchant/settings">Sign in to verify your contacts</a>.</p> :
      <form onSubmit={register}>
        <label>Your name<input name="name" required minLength={2} maxLength={150} /></label>
        <label>Trade name<input name="trade_name" required minLength={2} maxLength={150} /></label>
        <label>Email<input name="email" required type="email" /></label>
        <label>Phone with country code<input name="phone" placeholder="+919876543210" required /></label>
        <label>Password<input name="password" required type="password" minLength={12} maxLength={200} autoComplete="new-password" /></label>
        <button disabled={action.busy}>Create merchant account</button>
      </form>}
    <ErrorNotice message={action.error} />
  </section>;
}

function RulesFields({ rules }: {rules?:Rules|null}) {
  return <>
    <label>First delivery PIN<input name="pin_min" required pattern="[1-9][0-9]{5}" defaultValue={rules?.pin_min} /></label>
    <label>Last delivery PIN<input name="pin_max" required pattern="[1-9][0-9]{5}" defaultValue={rules?.pin_max} /></label>
    <label>Delivery days<input name="days" type="number" required min="0" max="30" defaultValue={rules?.days ?? 2} /></label>
    <label>Delivery charge (Rs)<input name="charge" type="number" required min="0" step=".01" defaultValue={(rules?.charge_paise ?? 0)/100} /></label>
    <label>Free delivery from (Rs)<input name="free" type="number" min=".01" step=".01" defaultValue={rules?.free_from_paise ? rules.free_from_paise/100 : ''} /></label>
    <label>Changed-mind return cost (Rs)<input name="return_cost" required type="number" min="0" step=".01" defaultValue={(rules?.return_cost_paise ?? 0)/100} /></label>
    <label className="feed-wide">Return rule<textarea name="return_policy" required maxLength={500} defaultValue={rules?.return_policy} /></label>
  </>;
}

type SettlementAccount={id:string;effective_at:string};
function SettlementSettings({session}:{session:Session}) {
  const action=useAction();
  const [accounts,setAccounts]=useState<{enabled:boolean;current:SettlementAccount|null;pending:SettlementAccount[];security_notice:string|null}>();
  const [token,setToken]=useState('');
  const [requested,setRequested]=useState(false);
  const base='/merchant/settlement';
  const refresh=async()=>setAccounts(await api(base));
  useEffect(()=>{void action.run(refresh);},[]);
  return <section id="settlements" className="activity">
    <h2>Settlement account</h2>
    {accounts?.current ? <p>Verified account ending {accounts.current.id.slice(-6)}</p> : <p>No verified settlement account.</p>}
    {accounts?.pending.map(item=><p key={item.id}>Account change scheduled for {new Date(item.effective_at).toLocaleString('en-IN',
      {dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'})} IST.</p>)}
    {accounts?.security_notice && <p role="status">{accounts.security_notice}</p>}
    {accounts?.enabled && <form onSubmit={event=>{
      event.preventDefault();
      const code=String(new FormData(event.currentTarget).get('code') ?? '');
      void action.run(async()=>{
        if (!requested) { await api(base+'/code',{token},session);setRequested(true);return; }
        await api(base+'/verify',{token,code},session);
        setRequested(false);setToken('');await refresh();
      });
    }}>
      <label>Payment partner token<input required value={token} disabled={requested} onChange={event=>setToken(event.target.value)} /></label>
      {requested && <label>Email verification code<input name="code" required /></label>}
      <button disabled={action.busy}>{requested?'Confirm settlement account':'Send security code'}</button>
      {requested && <button type="button" className="secondary" onClick={()=>{setToken('');setRequested(false);}}>Start over</button>}
    </form>}
    <ErrorNotice message={action.error} />
  </section>;
}

export function MerchantSettings({session}:{session:Session}) {
  const action=useAction(),[data,setData]=useState<{profile:Profile|null;documents:Document[]}>();
  const [notice,setNotice]=useState('');
  const base='/merchant/profile';
  const refresh=async()=>setData(await api(base));
  useEffect(()=>{void action.run(refresh);},[]);
  const profile=data?.profile;
  function save(event:FormEvent<HTMLFormElement>,onboarding:boolean) {
    event.preventDefault();
    const form=new FormData(event.currentTarget);
    const delivery={pin_min:value(form,'pin_min'),pin_max:value(form,'pin_max'),days:Number(form.get('days')),
      charge_paise:rupees(form,'charge'),free_from_paise:value(form,'free') ? rupees(form,'free') : null,
      return_policy:value(form,'return_policy'),return_cost_paise:rupees(form,'return_cost')};
    void action.run(async()=>{
      await api(base+(onboarding?'/business':'/rules'),onboarding?{legal_name:value(form,'legal_name'),
        gstin:value(form,'gstin') || null,shop_address:value(form,'address'),pin:value(form,'pin'),delivery}:delivery,session);
      await refresh(); setNotice('Settings saved.');
    });
  }
  return <section className="card"><h1>Merchant settings</h1>
    {!data && !action.error && <p role="status">Loading settings…</p>}
    {data && !profile && <p>This existing storefront uses the delivery and return values on its offers.</p>}
    {profile && <>
      <p>{profile.trade_name} · <strong>{profile.state.replaceAll('_',' ')}</strong></p>
      {profile.review_note && <p>{profile.review_note}</p>}
      {profile.state==='registered' && (['email','phone'] as const).map(channel=><form key={channel} onSubmit={event=>{
        event.preventDefault();
        const code=value(new FormData(event.currentTarget),'code');
        void action.run(async()=>{await api(base+'/verify',{channel,code},session);await refresh();setNotice('Contact verified.');});
      }}>
        <h2>{channel==='email'?'Email':'Phone'}</h2>
        {profile[channel==='email'?'verified_email_at':'verified_phone_at'] ? <p>Verified</p> : <>
          <button type="button" className="secondary" disabled={action.busy} onClick={()=>void action.run(async()=>{
            await api(base+'/code',{channel},session);setNotice('Verification code sent.');
          })}>Send {channel} code</button>
          <label>{channel==='email'?'Email':'Phone'} code<input name="code" required /></label>
          <button disabled={action.busy}>Verify {channel}</button>
        </>}
      </form>)}
      {profile.state==='details_complete' && <>
        <form className="feed-form" onSubmit={event=>save(event,true)}>
          <label>Legal name<input name="legal_name" required minLength={2} defaultValue={profile.legal_name ?? ''} /></label>
          <label>GSTIN if registered<input name="gstin" maxLength={15} defaultValue={profile.gstin ?? ''} /></label>
          <label>Shop address<input name="address" required minLength={5} defaultValue={profile.shop_address ?? ''} /></label>
          <label>Shop PIN<input name="pin" required pattern="[1-9][0-9]{5}" defaultValue={profile.pin ?? ''} /></label>
          <RulesFields rules={profile.delivery} /><button disabled={action.busy}>Save business details</button>
        </form>
        <form onSubmit={event=>{
          event.preventDefault();
          const file=new FormData(event.currentTarget).get('document');
          if (!(file instanceof File) || !file.size) return;
          void action.run(async()=>{
            const response=await fetch('/api/v1'+base+'/documents',{method:'POST',headers:{
              'content-type':'application/octet-stream','x-csrf-token':session.csrf_token,
            },body:file});
            if (!response.ok) throw new Error((await response.json()).error?.message ?? 'Upload failed.');
            await refresh();setNotice('Proof uploaded.');
          });
        }}><label>Private business proof (PDF, JPG, PNG)<input type="file" name="document" required accept="application/pdf,image/png,image/jpeg" /></label>
          <button disabled={action.busy}>Upload proof</button>
        </form>
        <div className="actions"><button disabled={action.busy} onClick={()=>void action.run(async()=>{
          await api(base+'/submit',{},session);await refresh();setNotice('Sent to operations.');
        })}>Submit for review</button></div>
      </>}
      {data?.documents.map((document,index)=><p key={document.id}><a href={'/api/v1/merchant/documents/'+document.id}>Download proof {index+1}</a></p>)}
      {['active','paused'].includes(profile.state) && <>
        <SettlementSettings session={session} />
        <form className="feed-form" onSubmit={event=>save(event,false)}><RulesFields rules={profile.delivery} />
          <button disabled={action.busy}>Save delivery and return rules</button></form>
        {profile.operator_paused_at ? <p>ShopSherpa paused this storefront.</p> : <div className="actions"><button className="secondary" disabled={action.busy} onClick={()=>void action.run(async()=>{
          await api(base+'/storefront',{action:profile.state==='active'?'pause':'resume'},session);await refresh();
        })}>{profile.state==='active'?'Pause storefront':'Resume storefront'}</button></div>}
      </>}
    </>}
    {notice && <p role="status">{notice}</p>}<ErrorNotice message={action.error} />
  </section>;
}

export function MerchantReviews({session}:{session:Session}) {
  const action=useAction(),[queue,setQueue]=useState<(Profile & {documents:Document[]|null})[]>();
  const base='/ops/merchants';
  const refresh=async()=>setQueue(await api(base));
  useEffect(()=>{void action.run(refresh);},[]);
  return <section className="card"><h1>Merchants</h1>
    {!queue && !action.error && <p role="status">Loading merchants…</p>}
    {queue?.length===0 && <p>No merchants to review or manage.</p>}
    {queue?.map(profile=><article className="order" key={profile.organization_id}>
      <h2>{profile.trade_name}</h2><p>{profile.legal_name} · {profile.shop_address} · {profile.pin}</p>
      <p>{profile.operator_paused_at ? 'Paused by ShopSherpa' : profile.state.replaceAll('_',' ')}</p>
      <p>{profile.gstin || 'No GSTIN supplied'}</p>
      {profile.review_flags.length>0 && <p>{profile.review_flags.join(' · ')}</p>}
      {profile.documents?.map((document,index)=><p key={document.id}><a href={'/api/v1/merchant/documents/'+document.id}>Download proof {index+1}</a></p>)}
      {(profile.state==='under_review' || profile.state==='active' || profile.operator_paused_at) && <form key={profile.state} onSubmit={event=>{
        event.preventDefault();
        const decision=(event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
        const note=value(new FormData(event.currentTarget),'note');
        const endpoint=profile.state==='under_review'?'/decision':'/pause';
        void action.run(async()=>{await api(base+'/'+profile.organization_id+endpoint,{action:decision,note},session);await refresh();});
      }}>
        <label>Review note<textarea name="note" required maxLength={2000} /></label>
        <div className="actions">{profile.state==='under_review' ? <><button value="approve" disabled={action.busy}>Approve merchant</button>
          <button value="return" className="secondary" disabled={action.busy}>Return application</button></> :
          profile.operator_paused_at ? <button value="restore" disabled={action.busy}>Restore storefront</button> :
          <button value="pause" className="secondary" disabled={action.busy}>Pause storefront</button>}</div>
      </form>}
    </article>)}
    <ErrorNotice message={action.error} />
  </section>;
}
