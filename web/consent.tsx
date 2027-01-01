import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, ErrorNotice, rupees, useAction, type Session } from './shared.js';
import { Badge, Skeleton } from './ui.js';

type Connection = {
  agent: { name: string; developer: string; notice_version: string; notice: string };
  defaults: { validity_days: number; allow_purchase_requests: boolean; order_limit_paise: number; month_limit_paise: number };
};
type Credential = { token: string; expires_at: string };

export function Consent({ agentKey, session }: { agentKey: string; session: Session }) {
  const [details, setDetails] = useState<Connection>();
  const [loadError, setLoadError] = useState<Error>();
  const [purchases, setPurchases] = useState(false);
  const [credential, setCredential] = useState<Credential>();
  const [copied, setCopied] = useState(false);
  const { busy, error, run } = useAction();
  const path = '/agent-connect/' + encodeURIComponent(agentKey);

  function load() {
    setLoadError(undefined);
    setDetails(undefined);
    api<Connection>(path).then(connection => {
      setDetails(connection);
      setPurchases(connection.defaults.allow_purchase_requests);
    }).catch(setLoadError);
  }
  useEffect(load, [path]);

  if (loadError) return <section className="card narrow">
    <h1>{loadError instanceof ApiError && loadError.status === 404 ? 'Agent connection unavailable' : 'Could not load agent details'}</h1>
    <ErrorNotice message={loadError.message} />
    <div className="actions"><button className="secondary" onClick={load}>Try again</button><a href="/agents">Back to My agents</a></div>
  </section>;
  if (!details) return <section className="card narrow"><h1>Connect an agent</h1><Skeleton label="Loading agent details…" /></section>;

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    if (!details) return;
    void run(async () => {
      const connected = await api<Credential>(path, { notice_version: details.agent.notice_version,
        consent: fields.has('consent'), allow_purchase_requests: purchases, validity_days: Number(fields.get('days')) }, session);
      setCredential(connected);
    });
  }

  if (credential) return <section className="card narrow">
    <h1>{details.agent.name} connected</h1>
    <p className="change-notice" role="status">Copy this token now. It is shown once.</p>
    <label className="token-copy">Agent token<input spellCheck={false} readOnly value={credential.token} onFocus={event => event.currentTarget.select()} /></label>
    <p>Expires {new Date(credential.expires_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', timeStyle: 'short', dateStyle: 'medium' })} IST</p>
    <div className="actions">
      <button onClick={() => void run(async () => { await navigator.clipboard.writeText(credential.token); setCopied(true); })}>
        {copied ? 'Copied' : 'Copy token'}
      </button>
      <a href="/agents">Done</a>
    </div>
    <ErrorNotice message={error} />
  </section>;

  return <section className="card narrow">
    <h1>Connect {details.agent.name}</h1>
    <p>Developed by {details.agent.developer}</p>
    <form onSubmit={connect}>
      <div className={purchases !== details.defaults.allow_purchase_requests ? 'info-note' : 'checkout-item'}>
        <Badge tone="info">{purchases !== details.defaults.allow_purchase_requests ? 'Changed from default' : 'Default access'}</Badge>
        <label className="checkbox"><input type="checkbox" checked={purchases} onChange={event => setPurchases(event.target.checked)} />
          Allow quotes and purchase requests</label>
        <p>{purchases ? details.agent.name + ' may request purchases up to ' + rupees(details.defaults.order_limit_paise) +
          ' at a time and ' + rupees(details.defaults.month_limit_paise) + ' per month. You approve every purchase.' :
          details.agent.name + ' can search the catalogue.'}</p>
      </div>
      <label>Access duration (days)<input type="number" name="days" min={1} max={details.defaults.validity_days}
        defaultValue={details.defaults.validity_days} required /></label>
      <section aria-label="Privacy notice"><h2>Privacy notice</h2><p>{details.agent.notice}</p><small>Version {details.agent.notice_version}</small></section>
      <label className="checkbox"><input type="checkbox" name="consent" required /> I read the notice and agree to connect this agent</label>
      <div className="actions"><button disabled={busy}>Connect agent</button><a href="/agents">Cancel</a></div>
    </form>
    <ErrorNotice message={error} />
  </section>;
}
