
import { useEffect,useState,type FormEvent } from 'react';
import { api,ErrorNotice,rupees,useAction,type Session } from './shared.js';

type Entry={id:string;sku:string;title:string;variant:string;power_w:number|null;power_confirmed:boolean;price_paise:number;
  stock:number;delivery_paise:number;delivery_days:number;return_policy:string;catalogue_product_id:string|null;
  catalogue_held:boolean;decision:string|null;points:number|null;
  suggestion:{id:string;power_w:number;evidence:string;state:'suggested'}|null};
type Match={id:string;sku:string;points:number;decision:string;note:string|null;
  facts:{title:string;brand:string;model:string;power_w:number;variant:string};
  candidate_title:string|null;candidate_brand:string|null;candidate_model:string|null;candidate_power:number|null};
type Correction={id:string;explanation:string;current_title:string;proposed_title:string};
const requestData=(event:FormEvent<HTMLFormElement>)=>{event.preventDefault();return new FormData(event.currentTarget);};

export function MerchantCatalogue({session}:{session:Session}) {
  const action=useAction(),[items,setItems]=useState<Entry[]>(),[notice,setNotice]=useState('');
  const base='/merchant/catalogue';
  const refresh=async()=>setItems(await api(base));
  useEffect(()=>{void action.run(refresh);},[]);
  const batch=items?.filter(item=>(item.power_w===null || !item.power_confirmed) && !item.suggestion) ?? [];
  return <section className="card"><h1>Catalogue</h1><p><a href="/api/v1/merchant/catalogue.csv">Export catalogue CSV</a></p>
    {!items && !action.error && <p role="status">Loading offers…</p>}
    {items?.length===0 && <p>No offers yet. Publish a feed to add products.</p>}
    {batch.length>0 && <div className="actions"><button className="secondary" disabled={action.busy} onClick={()=>void action.run(async()=>{
      const result=await api<{results:{status:string}[]}>(base+'/suggestions/batch',{offer_ids:batch.map(item=>item.id)},session);
      const count=result.results.filter(item=>item.status==='suggested').length;
      setNotice(count+' of '+result.results.length+' offers have suggestions to review.');
      await refresh();
    })}>Suggest missing power for {batch.length} offers</button></div>}
    {items?.map(item=><article key={item.id} className="order">
      <h2>{item.title}</h2><p>{item.sku} · {item.variant} · {item.stock} in stock · {rupees(item.price_paise)}</p>
      {item.decision && <p>{item.catalogue_held?'Waiting for product review':item.decision} · {item.points} points</p>}
      {item.power_w && <p>{item.power_w} W · {item.power_confirmed?'confirmed':'suggested from title'}</p>}
      {(item.power_w===null || !item.power_confirmed) && <div>
        {item.suggestion && <p><strong>Suggested {item.suggestion.power_w} W</strong> · “{item.suggestion.evidence}”</p>}
        <div className="actions">
          <button type="button" className="secondary" disabled={action.busy} onClick={()=>void action.run(async()=>{
            const result=await api<{suggestion:Entry['suggestion']}>(base+'/'+item.id+'/suggestions',{},session);
            setNotice(result.suggestion ? 'Review the suggested power before confirming.' : 'No power suggestion found. Enter the verified power manually.');
            await refresh();
          })}>{item.suggestion ? 'Refresh suggestion' : 'Suggest power'}</button>
          {item.suggestion && <button type="button" disabled={action.busy} onClick={()=>void action.run(async()=>{
            await api(base+'/'+item.id+'/suggestions/'+item.suggestion!.id+'/confirm',{},session);
            setNotice('Suggested power confirmed by merchant.');
            await refresh();
          })}>Confirm suggested power</button>}
        </div>
        <form onSubmit={event=>{
        const form=requestData(event);
        void action.run(async()=>{await api(base+'/'+item.id+'/confirm-power',{power_w:Number(form.get('power'))},session);await refresh();});
        }}><label>Verified power (W)<input type="number" name="power" min="1" max="10000" required defaultValue={item.power_w ?? ''} /></label>
          <button disabled={action.busy}>Save verified power</button>
        </form>
      </div>}
      <details><summary>Edit offer terms</summary>
        <form className="feed-form" onSubmit={event=>{
          const form=requestData(event);
          void action.run(async()=>{
            await api(base+'/'+item.id+'/terms',{price_paise:Math.round(Number(form.get('price'))*100),
              delivery_paise:Math.round(Number(form.get('shipping'))*100),delivery_days:Number(form.get('days')),
              return_policy:form.get('rule')},session);
            await refresh();setNotice('Offer saved.');
          });
        }}>
          <label>Price (Rs)<input type="number" name="price" min=".01" step=".01" required defaultValue={item.price_paise/100} /></label>
          <label>Delivery (Rs)<input type="number" name="shipping" min="0" step=".01" required defaultValue={item.delivery_paise/100} /></label>
          <label>Delivery days<input type="number" name="days" min="0" max="30" required defaultValue={item.delivery_days} /></label>
          <label>Return rule<textarea name="rule" required maxLength={500} defaultValue={item.return_policy} /></label>
          <button disabled={action.busy}>Save offer</button>
        </form>
      </details>
      {item.catalogue_product_id && <form onSubmit={event=>{
        const form=requestData(event),file=form.get('image');
        if (!(file instanceof File) || !file.size) return;
        void action.run(async()=>{
          const response=await fetch('/api/v1'+base+'/'+item.id+'/images',{method:'POST',headers:{
            'content-type':'application/octet-stream','x-csrf-token':session.csrf_token,
          },body:file});
          if (!response.ok) throw new Error((await response.json()).error?.message ?? 'Image upload failed.');
          setNotice('Product photo saved.');
        });
      }}><label>Product photo (JPG or PNG, 800 px minimum)<input name="image" type="file" required accept="image/png,image/jpeg" /></label>
        <button disabled={action.busy}>Upload product photo</button></form>}
      {item.catalogue_product_id && <details><summary>Propose shared product correction</summary>
        <form onSubmit={event=>{
          const form=requestData(event);
          void action.run(async()=>{await api(base+'/'+item.id+'/corrections',{
            title:form.get('title'),explanation:form.get('explanation'),
          },session);setNotice('Correction sent to operations.');});
        }}>
          <label>Proposed product title<input name="title" required minLength={10} maxLength={150} /></label>
          <label>Reason<textarea name="explanation" required maxLength={2000} /></label>
          <button disabled={action.busy}>Send correction</button>
        </form>
      </details>}
    </article>)}
    {notice && <p role="status">{notice}</p>}<ErrorNotice message={action.error} />
  </section>;
}

export function CatalogueOperations({session}:{session:Session}) {
  const action=useAction(),[data,setData]=useState<{matches:Match[];corrections:Correction[];images:{id:string;reason:string;width:number;height:number}[]}>();
  const base='/ops/catalogue';
  const refresh=async()=>setData(await api(base));
  useEffect(()=>{void action.run(refresh);},[]);
  function decide(event:FormEvent<HTMLFormElement>,type:string,id:string) {
    const form=requestData(event);
    const decision=(event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
    void action.run(async()=>{await api(base+'/'+type+'/'+id,{action:decision,note:form.get('note')},session);await refresh();});
  }
  return <section className="card"><h1>Catalogue operations</h1><p><a href="/">Merchant review</a></p>
    {!data && !action.error && <p role="status">Loading catalogue reviews…</p>}
    {data && !data.matches.length && !data.corrections.length && !data.images.length && <p>No catalogue reviews waiting.</p>}
    {data?.matches.map(item=><article key={item.id} className="order">
      <h2>{item.sku} · {item.points} points · {item.decision}</h2>
      <div className="feed-form">
        <div><strong>Incoming</strong><p>{item.facts.title}</p><p>{item.facts.brand} · {item.facts.model} · {item.facts.power_w ?? 'Power unknown'}</p></div>
        <div><strong>Candidate</strong><p>{item.candidate_title ?? 'No candidate'}</p><p>{item.candidate_brand} · {item.candidate_model} · {item.candidate_power ?? 'Power unknown'}</p></div>
      </div>
      {item.note && <p>{item.note}</p>}
      <form onSubmit={event=>decide(event,'matches',item.id)}>
        <label>Decision note<textarea name="note" required maxLength={2000} /></label>
        <div className="actions">
          {item.decision==='review' && <button value="join" disabled={action.busy}>Join offers</button>}
          <button value="separate" className="secondary" disabled={action.busy}>Keep product separate</button>
        </div>
      </form>
    </article>)}
    {data?.corrections.map(item=><article key={item.id} className="order">
      <h2>Product title correction</h2><p>{item.current_title} → {item.proposed_title}</p><p>{item.explanation}</p>
      <form onSubmit={event=>decide(event,'corrections',item.id)}><label>Decision note<textarea name="note" required maxLength={2000} /></label>
        <div className="actions"><button value="approve" disabled={action.busy}>Approve correction</button>
          <button value="reject" className="secondary" disabled={action.busy}>Reject correction</button></div>
      </form>
    </article>)}
    {data?.images.map(item=><article key={item.id} className="order">
      <h2>Reported image</h2><p>{item.reason} · {item.width} × {item.height} px</p>
      <img src={'/api/v1/ops/catalogue/images/'+item.id} alt="Reported product photo" className="product-photo" loading="lazy" />
      <form onSubmit={event=>decide(event,'images',item.id)}><label>Decision note<textarea name="note" required maxLength={2000} /></label>
        <div className="actions"><button value="restore" disabled={action.busy}>Restore image</button>
          <button value="remove" className="secondary" disabled={action.busy}>Remove image</button></div>
      </form>
    </article>)}
    <ErrorNotice message={action.error} />
  </section>;
}

export function ProductOffers({id,session}:{id:string;session:Session}) {
  const action=useAction(),[data,setData]=useState<{title:string;images:{id:string;width:number;height:number}[];offers:{offer_id:string;merchant:string;label:string;price_paise:number}[]}>();
  const refresh=async()=>setData(await api('/products/'+id));
  useEffect(()=>{void action.run(refresh);},[id]);
  return <section className="card"><p><a href="/">Search</a></p><h1>{data?.title ?? 'Product offers'}</h1>
    {!data && !action.error && <p role="status">Loading sellers…</p>}
    {data?.images.map(image=><article className="order" key={image.id}>
      <img src={'/api/v1/products/'+id+'/images/'+image.id} alt={data.title} className="product-photo" loading="lazy" />
      <details><summary>Report this photo</summary><form onSubmit={event=>{
        const form=requestData(event);
        void action.run(async()=>{
          await api('/products/'+id+'/images/'+image.id+'/report',{reason:form.get('reason')},session);
          await refresh();
        });
      }}><label>Report reason<textarea name="reason" required maxLength={2000} /></label>
        <button disabled={action.busy}>Send report</button></form></details>
    </article>)}
    {data?.offers.map(offer=><article className="order" key={offer.offer_id}>
      <h2>{offer.merchant}</h2><p>{offer.label} · {rupees(offer.price_paise)} item price</p></article>)}
    <ErrorNotice message={action.error} />
  </section>;
}
