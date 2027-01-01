import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';

export function Button({ tone = 'primary', className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: 'primary' | 'secondary' | 'danger';
}) {
  return <button className={`${tone} ${className}`.trim()} {...props} />;
}

export function Field({ label, children, error, hint }: { label: string; children: (props: {
  id: string; 'aria-invalid'?: true; 'aria-describedby'?: string;
}) => ReactNode; error?: string; hint?: string }) {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label}</label>
    {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': error || hint ? id + '-help' : undefined })}
    {error ? <small id={id + '-help'} className="field-error" role="alert">{error}</small> : hint && <small id={id + '-help'}>{hint}</small>}
  </div>;
}

export function Chip({ label, disabled, onRemove, children }: { label: string; disabled?: boolean; onRemove: () => void; children: ReactNode }) {
  return <Button tone="secondary" type="button" aria-label={'Remove ' + label} disabled={disabled} onClick={onRemove}>
    {children} <span aria-hidden="true">×</span>
  </Button>;
}

export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger'; children: ReactNode }) {
  return <span className={'badge badge-' + tone}>{children}</span>;
}

export function Skeleton({ label }: { label: string }) {
  return <div className="skeleton" role="status"><p>{label}</p><div aria-hidden="true" /><div aria-hidden="true" /></div>;
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty-state"><strong>{title}</strong>{children}</div>;
}

export function ErrorState({ message, retry, label = 'Try again' }: { message: string; retry?: () => void; label?: string }) {
  if (!message) return null;
  return <div className="error-state"><p className="error" role="alert">{message}</p>
    {retry && <Button tone="secondary" type="button" onClick={retry}>{label}</Button>}</div>;
}

export function Toast({ children }: { children: ReactNode }) {
  return <p className="toast" role="status">{children}</p>;
}

export function WorkspaceMenu({ label, dark, children }: { label: string; dark?: boolean; children: ReactNode }) {
  return <nav className={dark ? 'ops-menu' : 'workspace-menu'} aria-label={label}>
    <div className="workspace-links">{children}</div>
    <details className="workspace-drawer"><summary>{label} menu</summary><div className="workspace-drawer-links">{children}</div></details>
  </nav>;
}

export function PriceChange({ children }: { children: ReactNode }) {
  return <p className="change-notice" role="status">{children}</p>;
}

export function Countdown({ seconds }: { seconds: number }) {
  return <span className="countdown">Price held for <time>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</time></span>;
}

export function Table({ label, children }: { label: string; children: ReactNode }) {
  return <div className="table-scroll" tabIndex={0} role="region" aria-label={label}><table>{children}</table></div>;
}

export function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);
  return <dialog ref={dialog} aria-label={title} onClose={onClose} onKeyDown={event => {
    if (event.key !== 'Tab') return;
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href]',
    )).filter(control => control.getClientRects().length > 0 && control.tabIndex >= 0);
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }}>
    <h2>{title}</h2>
    {children}
    <Button tone="secondary" type="button" onClick={() => dialog.current?.close()}>Cancel</Button>
  </dialog>;
}
