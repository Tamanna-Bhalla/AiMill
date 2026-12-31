import { MerchantCatalogue,ProductOffers } from './catalogue-review.js';
import { MerchantRegistration,MerchantSettings } from './merchant-settings.js';
import { Operations } from './operations.js';
import { Search } from './buyer-search.js';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Approval } from './approval.js';
import { MerchantFeed } from './feed.js';
import { Agents } from './agents.js';
import { Consent } from './consent.js';
import { Sourcing } from './sourcing.js';
import { ComparisonPage } from './sourcing-comparison.js';
import { CompanyApprovals, Receiving, SourcingOrders } from './sourcing-orders.js';
import { Orders } from './orders.js';
import { OrderDetail } from './order-detail.js';
import { MerchantReturns } from './order-returns.js';
import { api, ErrorNotice, useAction, type Session } from './shared.js';

function SignIn({ onSignIn }: { onSignIn: (session: Session) => void }) {
  const { busy, error, run } = useAction();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(async () => {
      await api('/auth/login', { email: form.get('email'), password: form.get('password') });
      onSignIn(await api<Session>('/me'));
    });
  };
  return <section className="card narrow">
    <h1>Sign in</h1>
    <form onSubmit={submit}>
      <label>Email<input name="email" type="email" autoComplete="username" required /></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
      <button disabled={busy}>Sign in</button>
    </form>
    <p><a href="/register-merchant">Register a merchant</a></p>
    <ErrorNotice message={error} />
  </section>;
}

function App() {
  const [session, setSession] = useState<Session | null>();
  const { busy, error, run } = useAction();
  useEffect(() => { api<Session>('/me').then(setSession).catch(() => setSession(null)); }, []);
  const path = window.location.pathname;
  const merchant = session?.roles.some(role => role === 'merchant_owner' || role === 'catalogue_manager') ?? false;
  const sourcing = session?.roles.some(role => ['requester','approver','supplier'].includes(role)) ?? false;
  const operator = session?.roles.includes('operator') ?? false;
  let content: ReactNode;
  if (session === undefined) content = <p role="status">Loading…</p>;
  else if (!operator && (path==='/ops' || path.startsWith('/ops/'))) content = <section className="card"><h1>Operations access required</h1><p><a href="/">Return to ShopSherpa</a></p></section>;
  else if (!session) content = path==='/register-merchant' ? <MerchantRegistration /> : <SignIn onSignIn={setSession} />;
  else if (operator) content = <Operations pathname={path} session={session} />;
  else if (merchant && path==='/merchant/catalogue') content = <MerchantCatalogue session={session} />;
  else if (!merchant && path.startsWith('/products/')) content = <ProductOffers id={path.split('/')[2]} session={session} />;
  else if (merchant && path==='/merchant/settings') content = <MerchantSettings session={session} />;
  else if (sourcing && path.startsWith('/rfqs/') && path.endsWith('/comparison')) content = <ComparisonPage id={path.split('/')[2]} session={session} />;
  else if (sourcing && path === '/company-approvals') content = <CompanyApprovals session={session} />;
  else if (sourcing && path.startsWith('/purchase-orders/')) content = <Receiving id={path.split('/')[2]} session={session} />;
  else if (sourcing && path === '/purchase-orders') content = <SourcingOrders session={session} />;
  else if (sourcing) content = <Sourcing session={session} />;
  else if (path.startsWith('/approve/')) content = <Approval id={path.split('/')[2]} session={session} />;
  else if (path === '/agents' && !merchant) content = <Agents session={session} />;
  else if (path.startsWith('/agents/connect/') && !merchant) content = <Consent agentKey={path.split('/')[3]} session={session} />;
  else if (path.startsWith('/orders/') && !merchant) content = <OrderDetail id={path.split('/')[2]} session={session} />;
  else if (path === '/merchant/returns' && merchant) content = <MerchantReturns session={session} />;
  else if (path === '/orders') content = <Orders merchant={merchant} session={session} />;
  else if (merchant) content = <MerchantFeed session={session} />;
  else content = <Search session={session} />;
  return <>
    <header><nav aria-label="Main navigation">
      <a className="wordmark" href="/">ShopSherpa</a>
      {session && <>{operator ? <a href="/ops">Operations</a> : sourcing ? <><a href="/">Sourcing</a>{!session.roles.includes('supplier') && <a href="/company-approvals">Approvals</a>}<a href="/purchase-orders">Purchase orders</a></> : <><a href="/">{merchant ? 'Feed' : 'Search'}</a><a href="/orders">Orders</a>
        {merchant ? <><a href="/merchant/catalogue">Catalogue</a>{session.roles.includes('merchant_owner') && <a href="/merchant/settings">Settings</a>}</> : <a href="/agents">My agents</a>}</>}
        <span className="account">{session.full_name}</span>
        <button className="secondary" disabled={busy} onClick={() => void run(async () => {
          await api('/auth/logout', {}, session); setSession(null);
        })}>Sign out</button></>}
    </nav></header>
    <main className="stack"><ErrorNotice message={error} />{content}</main>
  </>;
}

createRoot(document.getElementById('root')!).render(<App />);
