'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import { ICP_NATIONALITIES } from '@/appointments/nationalities';
import { PROCEDURES } from '@/appointments/procedures';

type RequestRecord = {
  id: string;
  customerName: string;
  nie: string;
  nationality: string;
  email: string;
  procedureLabel: string;
  status: 'ACTIVE' | 'PAUSED' | 'MATCH_FOUND' | 'CLOSED';
  createdAt: string;
  lastCheckState: string | null;
  lastCheckedAt: string | null;
  lastTaskStatus: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'RETRY' | 'NEEDS_REVIEW' | null;
};

const statusLabel: Record<RequestRecord['status'], string> = {
  ACTIVE: 'Active', PAUSED: 'Paused', MATCH_FOUND: 'Review needed', CLOSED: 'Closed',
};

const checkStateLabel: Record<string, string> = {
  'known-empty': 'No appointments shown',
  'possible-availability': 'Possible availability · review email sent',
  'unrecognized-page': 'Portal page changed · review email sent',
  'captcha-or-access-check': 'Portal access needs review',
  'portal-check-failed': 'Portal check failed',
  'portal-timeout': 'Portal request timed out',
  'portal-network-error': 'Portal network connection failed',
  'browser-launch-failed': 'Checker browser failed to start',
  'chromium-binary-extraction-failed': 'Chromium binary could not be extracted',
  'chromium-arguments-failed': 'Chromium launch arguments failed',
  'chromium-process-failed': 'Chromium process failed to start',
  'browser-page-creation-failed': 'Browser page could not be created',
  'encryption-key-invalid': 'Saved request data could not be decrypted',
  'database-unreachable': 'Database could not be reached',
  'database-timeout': 'Database timed out',
  'database-not-found': 'Database is unavailable',
  'database-schema-mismatch': 'Database schema needs updating',
  'database-error': 'Database error',
  'identity-review-mismatch': 'Identity validation needs review',
  'admin-email-failed': 'Admin email delivery failed',
};

function formatCheckState(state: string) {
  if (checkStateLabel[state]) return checkStateLabel[state];
  const marker = state.lastIndexOf('-at-');
  if (marker > 0) {
    const reason = state.slice(0, marker);
    const phase = state.slice(marker + 4).replace(/-/g, ' ');
    return `${checkStateLabel[reason] ?? reason.replace(/-/g, ' ')} · ${phase}`;
  }
  return 'Portal page needs review';
}

export default function Dashboard() {
  const [authorized, setAuthorized] = useState(false);
  const [rows, setRows] = useState<RequestRecord[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const response = await fetch('/api/requests', { cache: 'no-store' });
    if (response.status === 401) { setAuthorized(false); return; }
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not load requests');
    setRows(data.requests);
    setAuthorized(true);
  }, []);

  useEffect(() => { void refresh().catch((e) => setError(e.message)); }, [refresh]);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError('');
    const form = new FormData(event.currentTarget);
    const response = await fetch('/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: form.get('password') }),
    });
    setBusy(false);
    if (!response.ok) { setError('The password was not accepted.'); return; }
    await refresh();
  }

  async function createRequest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError('');
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const payload = {
      customerName: form.get('customerName'),
      nie: form.get('nie'),
      nationality: form.get('nationality'),
      email: form.get('email'),
      procedureLabel: form.get('procedureLabel'),
    };
    const response = await fetch('/api/requests', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    const result = await response.json();
    setBusy(false);
    if (!response.ok) { setError(result.error || 'Could not save request'); return; }
    formElement.reset();
    await refresh();
  }

  async function updateStatus(id: string, status: RequestRecord['status']) {
    const response = await fetch('/api/requests', {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, status }),
    });
    if (!response.ok) { setError('Could not update request'); return; }
    await refresh();
  }

  async function logout() {
    await fetch('/api/logout', { method: 'POST' });
    setAuthorized(false); setRows([]);
  }

  if (!authorized) return <main className="login-wrap">
    <section className="login-card">
      <div className="eyebrow">BARCELONA · CITA PREVIA</div>
      <h1>Admin workspace</h1>
      <p>Sign in to manage appointment requests.</p>
      <form onSubmit={login} className="stack">
        <label>Admin password<input name="password" type="password" autoComplete="current-password" required /></label>
        <button disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  </main>;

  return <main className="shell">
    <header className="topbar">
      <div><div className="eyebrow">BARCELONA · IMMIGRATION APPOINTMENTS</div><h1>Request desk</h1></div>
      <button className="secondary" onClick={logout}>Sign out</button>
    </header>
    <section className="notice">
      <strong>Availability monitoring is active</strong>
      <span>The scheduled worker checks the official portal and emails the admin if availability or an unfamiliar page needs review. Staff complete any booking manually.</span>
    </section>
    <div className="columns">
      <section className="panel">
        <div className="panel-heading"><div><div className="eyebrow">NEW CUSTOMER</div><h2>Add request</h2></div></div>
        <form className="stack" onSubmit={createRequest}>
          <label>Full name<input name="customerName" required maxLength={250} autoComplete="off" /></label>
          <label>NIE<input name="nie" required maxLength={250} autoComplete="off" /></label>
          <label>Nationality<select name="nationality" required defaultValue="">
            <option value="" disabled>Select nationality…</option>
            {ICP_NATIONALITIES.map((nationality) => <option key={nationality} value={nationality}>{nationality}</option>)}
          </select></label>
          <label>Customer email<input name="email" type="email" required maxLength={250} autoComplete="off" /></label>
          <label>Procedure<select name="procedureLabel" defaultValue={PROCEDURES[0].label}>
            {PROCEDURES.map(({ label }) => <option key={label} value={label}>{label}</option>)}
            <option>Other / verify with customer</option>
          </select></label>
          <button disabled={busy}>{busy ? 'Saving…' : 'Save request'}</button>
          <small>Enter identity details as provided by the customer. They must match the official document.</small>
        </form>
        {error && <p className="error" role="alert">{error}</p>}
      </section>
      <section className="panel requests-panel">
        <div className="panel-heading"><div><div className="eyebrow">CUSTOMER QUEUE</div><h2>{rows.length} requests</h2></div><button className="secondary" onClick={() => void refresh()}>Refresh</button></div>
        {rows.length === 0 ? <div className="empty">No requests yet. Add the first customer to get started.</div> :
          <div className="table-wrap"><table><thead><tr><th>Customer</th><th>Identity</th><th>Procedure</th><th>Status</th><th>Manage</th></tr></thead>
            <tbody>{rows.map((row) => <tr key={row.id}>
              <td><strong>{row.customerName}</strong><small>{row.email}</small></td>
              <td><span>{row.nie}</span><small>{row.nationality}</small></td>
              <td>{row.procedureLabel}</td>
              <td><span className={`status status-${row.status.toLowerCase()}`}>{statusLabel[row.status]}</span>
                <small>{row.lastCheckState ? formatCheckState(row.lastCheckState) : row.lastTaskStatus === 'QUEUED' ? 'Check queued' : 'Not checked yet'}</small>
                {row.lastCheckedAt && <small>Checked {new Date(row.lastCheckedAt).toLocaleString()}</small>}
              </td>
              <td><select aria-label={`Update status for ${row.customerName}`} value={row.status} onChange={(event) => void updateStatus(row.id, event.target.value as RequestRecord['status'])}>
                <option value="ACTIVE">Active</option><option value="PAUSED">Paused</option><option value="MATCH_FOUND">Review needed</option><option value="CLOSED">Closed</option>
              </select></td>
            </tr>)}</tbody></table></div>}
      </section>
    </div>
  </main>;
}
