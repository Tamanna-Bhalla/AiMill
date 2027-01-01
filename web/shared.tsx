import { useState } from 'react';
import { ErrorState } from './ui.js';

export type Session = { user_id: string; full_name: string; roles: string[]; csrf_token: string };

const money = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
export const rupees = (paise: number) => 'Rs ' + money.format(paise / 100);

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

export async function api<T>(path: string, body?: unknown, session?: Session, method = 'POST'): Promise<T> {
  const response = await fetch('/api/v1' + path, body === undefined ? {} : {
    method,
    headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID(),
      ...(session && { 'x-csrf-token': session.csrf_token }) },
    body: JSON.stringify(body),
  });
  if (response.status === 204) return undefined as T;
  const data = await response.json();
  if (!response.ok) throw new ApiError(response.status, data.error?.code ?? 'ERROR', data.error?.message ?? 'Request failed.');
  return data as T;
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (problem) { setError(problem instanceof Error ? problem.message : 'Request failed.'); }
    finally { setBusy(false); }
  }
  return { busy, error, run };
}

export function ErrorNotice({ message }: { message: string }) {
  return <ErrorState message={message} />;
}
