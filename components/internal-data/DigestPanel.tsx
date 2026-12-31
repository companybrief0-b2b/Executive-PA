'use client'

import { useMemo, useState } from 'react'
import { observe } from '@/lib/internal-data/observations'
import { openVault, type NameMap, type VaultRecord } from '@/lib/internal-data/vault'
import type { Digest } from '@/lib/internal-data/types'

// The latest digest, in words and numbers-in-bands. Customer names are decrypted only in
// this browser, only after the passphrase is entered, and are dropped when the page closes.

const TONE: Record<string, string> = {
  watch: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700/50 dark:bg-amber-900/20 dark:text-amber-100',
  good: 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-700/50 dark:bg-emerald-900/20 dark:text-emerald-100',
  note: 'border-gray-200 bg-white text-gray-700 dark:border-white/10 dark:bg-gray-800 dark:text-gray-200',
}

function Metric({ label, rows }: { label: string; rows: [string, string | undefined][] }) {
  const shown = rows.filter(([, v]) => v)
  if (shown.length === 0) return null
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4 dark:border-white/10 dark:bg-gray-800">
      <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-gray-400 dark:text-gray-500">{label}</p>
      <dl className="mt-2 space-y-1.5">
        {shown.map(([k, v]) => (
          <div key={k} className="flex items-baseline justify-between gap-3 text-sm">
            <dt className="text-gray-500 dark:text-gray-400">{k}</dt>
            <dd className="text-right font-semibold text-gray-900 dark:text-white">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

export default function DigestPanel({
  id, digest, createdAt, onDelete,
}: {
  id: string
  digest: Digest
  createdAt: string
  onDelete: (id: string) => void
}) {
  const [names, setNames] = useState<NameMap | null>(null)
  const [asking, setAsking] = useState(false)
  const [passphrase, setPassphrase] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const label = (token: string, fallback: string) => names?.[token] ?? fallback
  const observations = useMemo(
    () => observe(digest, (t, rank) => label(t, rank ? `Customer ${rank}` : 'A customer')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [digest, names],
  )

  async function unlock() {
    setBusy(true); setError(null)
    try {
      const res = await fetch('/api/internal-data/vault')
      const { vault } = (await res.json()) as { vault: VaultRecord | null }
      if (!vault) throw new Error('No encrypted customer list yet.')
      const opened = await openVault(passphrase, vault)
      setNames(opened.names); setAsking(false); setPassphrase('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open the customer list.')
    }
    setBusy(false)
  }

  const d = digest
  const customers = d.customers?.top ?? []

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Latest digest</h2>
          <p className="text-sm text-gray-500 dark:text-gray-400">
            Numbers to {d.window.latest_quarter} · saved {new Date(createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {names ? (
            <button type="button" onClick={() => setNames(null)} className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm text-gray-600 hover:text-gray-900 dark:border-white/10 dark:text-gray-300">Hide names</button>
          ) : (
            <button type="button" onClick={() => setAsking(v => !v)} className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm text-gray-600 hover:text-gray-900 dark:border-white/10 dark:text-gray-300">Show customer names</button>
          )}
          <button type="button" onClick={() => onDelete(id)} className="rounded-lg px-3 py-1.5 text-sm text-gray-400 hover:text-red-600">Delete</button>
        </div>
      </div>

      {asking && !names && (
        <div className="rounded-xl bg-slate-50 p-4 dark:bg-white/5">
          <p className="text-xs text-gray-500 dark:text-gray-400">Your passphrase decrypts the names in this browser only. It is not sent anywhere.</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <input type="password" autoComplete="off" value={passphrase} onChange={e => setPassphrase(e.target.value)} onKeyDown={e => e.key === 'Enter' && unlock()} placeholder="Passphrase" className="min-w-0 flex-1 rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm sm:max-w-xs dark:border-white/10 dark:bg-gray-900" />
            <button type="button" onClick={unlock} disabled={busy || !passphrase} className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 dark:bg-white dark:text-gray-900">{busy ? 'Opening…' : 'Unlock'}</button>
          </div>
          {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
        </div>
      )}

      {observations.length > 0 && (
        <ul className="space-y-2">
          {observations.map((o, i) => (
            <li key={i} className={`rounded-xl border px-4 py-3 text-sm leading-relaxed ${TONE[o.tone]}`}>{o.text}</li>
          ))}
        </ul>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Metric label="Revenue" rows={[['Last 12 months', d.revenue?.ltm_growth], ['Latest quarter vs a year ago', d.revenue?.yoy], ['Latest quarter vs the one before', d.revenue?.qoq]]} />
        <Metric label="Bookings" rows={[['Last 12 months', d.bookings?.ltm_growth], ['Latest quarter vs a year ago', d.bookings?.yoy], ['Latest quarter vs the one before', d.bookings?.qoq]]} />
        <Metric label="Book-to-bill" rows={[['Latest quarter', d.book_to_bill?.last_quarter], ['Last 12 months', d.book_to_bill?.ltm], ['Quarters in a row below 1', d.book_to_bill?.quarters_below_1 !== undefined ? String(d.book_to_bill.quarters_below_1) : undefined]]} />
        <Metric label="Backlog" rows={[['Covers', d.backlog?.coverage], ['Due within 90 days', d.backlog?.due_within_90_days]]} />
        <Metric label="Concentration" rows={[['Largest customer', d.concentration?.top1], ['Top 3', d.concentration?.top3], ['Top 5', d.concentration?.top5], ['Level', d.concentration?.level], ['Active customers', d.concentration?.customers]]} />
        {d.customers?.lapsed && <Metric label="Lapsed customers" rows={[['How many', d.customers.lapsed.count], ['Share of last year’s revenue', d.customers.lapsed.prior_share]]} />}
      </div>

      {d.customers?.suppressed && (
        <p className="rounded-xl bg-gray-50 px-4 py-3 text-sm text-gray-600 dark:bg-white/5 dark:text-gray-300">
          There are too few customers to describe any one of them without identifying it, so individual customers are not shown.
        </p>
      )}

      {customers.length > 0 && (
        <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white dark:border-white/10 dark:bg-gray-800">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-left text-[11px] uppercase tracking-wider text-gray-400 dark:border-white/5">
                <th className="px-4 py-2.5">#</th><th className="px-2 py-2.5">Customer</th><th className="px-2 py-2.5">Share</th>
                <th className="px-2 py-2.5">Revenue</th><th className="px-2 py-2.5">Bookings</th><th className="px-2 py-2.5">Backlog</th><th className="px-2 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {customers.map(c => (
                <tr key={c.token} className="border-b border-gray-50 last:border-0 dark:border-white/5">
                  <td className="px-4 py-2.5 font-semibold text-gray-400">{c.rank}</td>
                  <td className="px-2 py-2.5 font-medium text-gray-900 dark:text-white">
                    {label(c.token, `Customer ${c.rank}`)}
                    {!names?.[c.token] && <span className="ml-2 font-mono text-[10px] text-gray-300 dark:text-gray-600">{c.token.slice(0, 6)}</span>}
                    {c.watch && <span className="ml-2 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 dark:bg-blue-900/30 dark:text-blue-300">watch: {c.watch}</span>}
                  </td>
                  <td className="px-2 py-2.5">{c.share}</td>
                  <td className="px-2 py-2.5 text-gray-600 dark:text-gray-300">{c.revenue_trend ?? '–'}</td>
                  <td className="px-2 py-2.5 text-gray-600 dark:text-gray-300">{c.bookings_trend ?? '–'}</td>
                  <td className="px-2 py-2.5 text-gray-600 dark:text-gray-300">{c.backlog_share ?? '–'}</td>
                  <td className="px-2 py-2.5">
                    {c.flags.map(f => (
                      <span key={f} className={`mr-1 rounded px-1.5 py-0.5 text-[10px] font-semibold ${f === 'new' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'}`}>{f}</span>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {(d.mix?.segments || d.mix?.regions) && (
        <div className="grid gap-3 sm:grid-cols-2">
          {([['Product lines', d.mix?.segments, 'Segment'], ['Regions', d.mix?.regions, 'Region']] as const).map(([title, list, fallback]) =>
            list ? (
              <Metric key={title} label={title} rows={list.map((g, i): [string, string] => [label(g.token, `${fallback} ${i + 1}`), `${g.share}${g.trend ? ` · ${g.trend}` : ''}`])} />
            ) : null,
          )}
        </div>
      )}
    </section>
  )
}
