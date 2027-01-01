import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, ErrorNotice, rupees, useAction, type Session } from './shared.js';
import { Badge, Button, EmptyState, ErrorState, Skeleton, Table } from './ui.js';

type Usage = { spent_paise: number; open_paise: number; used_paise: number; refunded_paise: number };
type Profile = {
  id: string; name: string; version: number; scopes: string[]; categories: string[];
  order_limit_paise: number; month_limit_paise: number; expires_at: string; revoked_at: string | null; operator_stopped_at: string | null;
  ended: boolean; usage: Usage;
};
type Event = { tool: string; status: number; outcome_code: string | null; started_at: string };
type Cancelled = { id: string; title: string; requested: boolean };
type Limits = Pick<Profile, 'order_limit_paise' | 'month_limit_paise' | 'version'>;
const labels: Record<string, string> = {
  'catalogue.read': 'Search catalogue', 'quote.create': 'Prepare a quote', 'order.request': 'Request your approval',
};

function timeLabel(date: string) {
  return new Date(date).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
}

function readPaise(raw: FormDataEntryValue | null) {
  const [whole, cents = ''] = String(raw ?? '').split('.');
  return Number(whole) * 100 + Number(cents.padEnd(2, '0'));
}

function AgentCard({ profile, session, reload }: { profile: Profile; session: Session; reload: () => Promise<void> }) {
  const path = '/agent-profiles/' + profile.id;
  const [editing, setEditing] = useState(false);
  const [challenge, setChallenge] = useState<Limits>();
  const [codeSent, setCodeSent] = useState(false);
  const [activity, setActivity] = useState<Event[]>();
  const [activityError, setActivityError] = useState(false);
  const [showActivity, setShowActivity] = useState(true);
  const [notice, setNotice] = useState('');
  const [cancelled, setCancelled] = useState<Cancelled[]>([]);
  const { busy, error, run } = useAction();

  function loadActivity() {
    setActivityError(false);
    setActivity(undefined);
    api<{ activity: Event[] }>(path + '/activity').then(result => setActivity(result.activity)).catch(() => setActivityError(true));
  }
  useEffect(loadActivity, [path]);

  async function save(limits: Limits, code?: string) {
    try {
      const changed = await api<Profile & { cancelled: Cancelled[] }>(path, {
        name: profile.name, scopes: profile.scopes, categories: profile.categories, expires_at: profile.expires_at,
        ...limits, ...(code && { limit_code: code }),
      }, session, 'PUT');
      setCancelled(changed.cancelled);
      setNotice('Limits saved.');
      setEditing(false); setChallenge(undefined); setCodeSent(false);
      await reload();
    } catch (problem) {
      if (problem instanceof ApiError && problem.code === 'LIMIT_CODE_REQUIRED') setChallenge(limits);
      else throw problem;
    }
  }

  function changeLimits(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const limits = { version: profile.version, order_limit_paise: readPaise(values.get('order')), month_limit_paise: readPaise(values.get('month')) };
    const code = values.get('code');
    void run(() => save(limits, typeof code === 'string' && code ? code : undefined));
  }

  return <article className="card agent-card agent-detail">
    <div>
    <div className="card-heading"><h2>{profile.name}</h2><Badge tone={profile.ended ? 'neutral' : 'success'}>{profile.revoked_at ? 'Stopped' : profile.ended ? 'Ended' : 'Active'}</Badge></div>
    {profile.operator_stopped_at && <p>Stopped by ShopSherpa.</p>}
    <label>Month usage <strong>{rupees(profile.usage.used_paise)} of {rupees(profile.month_limit_paise)}</strong>
      <meter value={profile.usage.used_paise} max={profile.month_limit_paise} />
    </label>
    <p>{rupees(profile.usage.spent_paise)} spent · {rupees(profile.usage.open_paise)} awaiting checkout</p>
    {profile.usage.refunded_paise > 0 && <p>{rupees(profile.usage.refunded_paise)} refunded this month</p>}
    <dl>
      <div><dt>Per order</dt><dd>{rupees(profile.order_limit_paise)}</dd></div>
      <div><dt>May do</dt><dd>{profile.scopes.map(scope => labels[scope] ?? scope).join(', ')}</dd></div>
      <div><dt>May not do</dt><dd>Approve purchases, pay, or change addresses or limits</dd></div>
      <div><dt>Approval</dt><dd>{profile.scopes.includes('order.request') ? 'Required for every purchase' : 'Cannot request a purchase'}</dd></div>
      <div><dt>Categories</dt><dd>{profile.categories.map(category => category.replaceAll('_', ' ')).join(', ')}</dd></div>
      <div><dt>{profile.revoked_at ? 'Stopped at' : 'Ends'}</dt><dd>{timeLabel(profile.revoked_at ?? profile.expires_at)}</dd></div>
    </dl>
    {!profile.ended && <div className="actions">
      <button className="secondary" disabled={busy} onClick={() => { setEditing(!editing); setChallenge(undefined); setCodeSent(false); }}>Change limits</button>
      <Button tone="danger" disabled={busy} onClick={() => void run(async () => {
        const result = await api<{ stopped_at: string; cancelled: Cancelled[] }>(path + '/revoke', {}, session);
        setCancelled(result.cancelled); setNotice(profile.name + ' was stopped at ' + timeLabel(result.stopped_at) + '.');
        setEditing(false);
        await reload();
      })}>Stop</Button>
    </div>}
    {!profile.ended && editing && <form onSubmit={changeLimits}>
      <label>Per order (Rs)<input name="order" defaultValue={profile.order_limit_paise / 100} inputMode="decimal" pattern="[0-9]+([.][0-9]{1,2})?" required
        onChange={() => { setChallenge(undefined); setCodeSent(false); }} /></label>
      <label>Per month (Rs)<input name="month" defaultValue={profile.month_limit_paise / 100} inputMode="decimal" pattern="[0-9]+([.][0-9]{1,2})?" required
        onChange={() => { setChallenge(undefined); setCodeSent(false); }} /></label>
      {challenge && <div className="stack">
        <p>Raising a limit requires a one-time code.</p>
        <button className="secondary" type="button" disabled={busy} onClick={() => void run(async () => {
          await api(path + '/limit-code', challenge, session);
          setCodeSent(true);
        })}>Send one-time code</button>
        {codeSent && <label>One-time code<input name="code" autoComplete="one-time-code" required /></label>}
      </div>}
      <button disabled={busy || Boolean(challenge && !codeSent)}>{codeSent ? 'Verify and save' : 'Save limits'}</button>
    </form>}
    <ErrorNotice message={error} />
    {notice && <div className="change-notice" role="status">
      <p>{notice} {cancelled.filter(quote => quote.requested).length} open requests cancelled. {cancelled.length} reservations released.</p>
      {cancelled.length > 0 && <ul>{cancelled.map(quote => <li key={quote.id}>{quote.title}</li>)}</ul>}
    </div>}
    </div>
    <section className="activity" aria-label={profile.name + ' activity'}>
      <div className="card-heading"><h3>Activity</h3><Button tone="secondary" aria-expanded={showActivity}
        onClick={() => setShowActivity(value => !value)}>{showActivity ? 'Hide activity' : 'See activity'}</Button></div>
      {showActivity && (activityError ? <ErrorState message="Activity cannot be loaded. Stopping still works." retry={loadActivity} label="Retry activity" /> :
        !activity ? <Skeleton label="Loading activity…" /> : activity.length === 0 ? <EmptyState title="No activity yet." /> :
          <Table label="Latest activity"><thead><tr><th scope="col">Action</th><th scope="col">Result</th></tr></thead>
            <tbody>{activity.map((event, index) => <tr key={event.started_at + index}><td>{event.tool.replaceAll('_', ' ')}<br /><small>{timeLabel(event.started_at)}</small></td>
              <td><Badge tone={event.status >= 400 ? 'warning' : 'success'}>{event.status >= 400 ? 'Refused' : 'Completed'}
                {event.outcome_code && ' · ' + event.outcome_code.toLowerCase().replaceAll('_', ' ')}</Badge></td></tr>)}</tbody>
          </Table>)}
    </section>
  </article>;
}

export function Agents({ session }: { session: Session }) {
  const [profiles, setProfiles] = useState<Profile[]>();
  const [loadError, setLoadError] = useState('');
  const [filter, setFilter] = useState('all');
  async function load() {
    setLoadError('');
    try { setProfiles((await api<{ profiles: Profile[] }>('/agent-profiles')).profiles); }
    catch (problem) { setLoadError(problem instanceof Error ? problem.message : 'Agents could not be loaded.'); }
  }
  useEffect(() => { void load(); }, []);
  const visible = profiles?.filter(profile => filter === 'all' || (filter === 'ended' ? profile.ended : !profile.ended));
  return <>
    <div className="card-heading">
      <h1>My agents</h1>
      <a href="/agents/connect/mitra">Connect an agent</a>
      {Boolean(profiles?.length) && <label>Show<select value={filter} onChange={event => setFilter(event.target.value)}>
        <option value="all">All agents</option><option value="active">Active</option><option value="ended">Ended</option>
      </select></label>}
    </div>
    <ErrorNotice message={loadError} />
    {loadError && <button onClick={() => void load()}>Retry agents</button>}
    {!profiles && !loadError && <section className="card"><Skeleton label="Loading agents…" /></section>}
    {profiles?.length === 0 && <section className="card"><EmptyState title="No agent is connected. You can shop without one." /></section>}
    {Boolean(profiles?.length && !visible?.length) && <section className="card"><p>No agents match this filter.</p></section>}
    {visible && <section className="stack" aria-label="Connected agents">
      {visible.map(profile => <AgentCard key={profile.id} profile={profile} session={session} reload={load} />)}
    </section>}
    <p className="muted">An agent never sees your password, card or UPI PIN.</p>
  </>;
}
