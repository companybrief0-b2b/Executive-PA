'use client'

import { useEffect, useMemo, useState } from 'react'
import { guessMapping, sensitiveHeaders, toRows, type ParseResult } from '@/lib/internal-data/parse'
import { buildUpload, type BuildResult } from '@/lib/internal-data/build'
import { passphraseProblem, type VaultRecord } from '@/lib/internal-data/vault'
import { observe } from '@/lib/internal-data/observations'
import type { ColumnMapping, Dataset, DatasetRows } from '@/lib/internal-data/types'

// Add a file, check the columns, make a digest. Everything on this screen runs in the
// browser: the file is never uploaded, and the amounts and names in it never leave this tab.
// What is sent is the digest (band labels) and the encrypted list of names.

const DATASETS: { id: Dataset; title: string; hint: string }[] = [
  { id: 'revenue', title: 'Revenue', hint: 'Invoices or sales lines: customer, date, amount.' },
  { id: 'bookings', title: 'Bookings', hint: 'Orders received: customer, order date, order value.' },
  { id: 'backlog', title: 'Backlog', hint: 'Open orders not yet delivered: customer, delivery date (if any), open amount.' },
]

const MAX_BYTES = 30 * 1024 * 1024

interface Slot {
  fileName: string
  headers: string[]
  records: Record<string, unknown>[]
  mapping: ColumnMapping
}

async function readTable(file: File): Promise<{ headers: string[]; records: Record<string, unknown>[] }> {
  const XLSX = await import('xlsx')
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true })
  const sheet = wb.Sheets[wb.SheetNames[0]]
  const records = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null, raw: true })
  const headers = [...new Set(records.slice(0, 200).flatMap(r => Object.keys(r)))]
  return { headers, records }
}

const FIELD_LABELS: { key: keyof ColumnMapping; label: string; required: boolean }[] = [
  { key: 'customer', label: 'Customer', required: true },
  { key: 'amount', label: 'Amount', required: true },
  { key: 'date', label: 'Date', required: false },
  { key: 'segment', label: 'Product line / segment', required: false },
  { key: 'region', label: 'Region / country', required: false },
]

export default function UploadWizard({
  hasVault, onUploaded,
}: {
  hasVault: boolean
  onUploaded: () => void
}) {
  const [slots, setSlots] = useState<Partial<Record<Dataset, Slot>>>({})
  const [errors, setErrors] = useState<Partial<Record<Dataset, string>>>({})
  const [vault, setVault] = useState<VaultRecord | null>(null)
  const [watchList, setWatchList] = useState<string[]>([])
  const [passphrase, setPassphrase] = useState('')
  const [confirm, setConfirm] = useState('')
  const [understood, setUnderstood] = useState(false)
  const [tagWatch, setTagWatch] = useState(true)
  const [busy, setBusy] = useState<'preparing' | 'sending' | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [result, setResult] = useState<BuildResult | null>(null)
  const [showJson, setShowJson] = useState(false)

  useEffect(() => {
    fetch('/api/internal-data/vault').then(r => r.json()).then(d => setVault(d.vault ?? null)).catch(() => {})
    fetch('/api/internal-data/watchlist').then(r => r.json()).then(d => setWatchList(d.names ?? [])).catch(() => {})
  }, [])

  const parsed = useMemo(() => {
    const out: Partial<Record<Dataset, ParseResult>> = {}
    for (const ds of DATASETS) {
      const slot = slots[ds.id]
      if (slot && slot.mapping.customer && slot.mapping.amount) out[ds.id] = toRows(slot.records, slot.mapping)
    }
    return out
  }, [slots])

  const dataset: DatasetRows = useMemo(() => {
    const d: DatasetRows = {}
    for (const ds of DATASETS) if (parsed[ds.id]?.rows.length) d[ds.id] = parsed[ds.id]!.rows
    return d
  }, [parsed])

  const ready = Object.keys(dataset).length > 0
  const creating = !vault && !hasVault

  async function onFile(ds: Dataset, file: File | undefined) {
    setResult(null); setMessage(null)
    if (!file) return
    if (file.size > MAX_BYTES) { setErrors(e => ({ ...e, [ds]: 'That file is over 30 MB. Export a smaller date range.' })); return }
    try {
      const { headers, records } = await readTable(file)
      if (!records.length) throw new Error('No rows found in the first sheet.')
      setSlots(s => ({ ...s, [ds]: { fileName: file.name, headers, records, mapping: guessMapping(headers) } }))
      setErrors(e => ({ ...e, [ds]: undefined }))
    } catch (err) {
      setErrors(e => ({ ...e, [ds]: err instanceof Error ? err.message : 'Could not read that file.' }))
    }
  }

  function setMapping(ds: Dataset, key: keyof ColumnMapping, value: string) {
    setResult(null)
    setSlots(s => ({ ...s, [ds]: { ...s[ds]!, mapping: { ...s[ds]!.mapping, [key]: value || null } } }))
  }

  function remove(ds: Dataset) {
    setResult(null)
    setSlots(s => { const n = { ...s }; delete n[ds]; return n })
  }

  async function prepare() {
    setMessage(null)
    const weak = passphraseProblem(passphrase)
    if (creating) {
      if (weak) { setMessage(weak); return }
      if (passphrase !== confirm) { setMessage('The two passphrases do not match.'); return }
      if (!understood) { setMessage('Please confirm you understand the passphrase cannot be recovered.'); return }
    } else if (!passphrase) { setMessage('Enter your passphrase to open the encrypted customer list.'); return }

    setBusy('preparing')
    try {
      const r = await buildUpload({ data: dataset, passphrase, vault, watchList, tagWatchList: tagWatch, asOf: new Date() })
      setResult(r)
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not prepare the digest.')
    }
    setBusy(null)
  }

  async function send() {
    if (!result) return
    setBusy('sending'); setMessage(null)
    try {
      const v = await fetch('/api/internal-data/vault', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(result.vault) })
      if (!v.ok) throw new Error('Could not save the encrypted customer list.')
      const d = await fetch('/api/internal-data/digests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ digest: result.digest }) })
      if (!d.ok) {
        const body = await d.json().catch(() => ({}))
        throw new Error(body.error === 'Rejected by the privacy firewall' ? `The privacy firewall rejected the digest: ${(body.problems ?? []).join('; ')}` : 'Could not save the digest.')
      }
      setVault(result.vault)
      setSlots({}); setResult(null); setPassphrase(''); setConfirm(''); setUnderstood(false)
      setMessage('Done. Your digest is saved. The file and its numbers were never uploaded.')
      onUploaded()
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Upload failed.')
    }
    setBusy(null)
  }

  const observations = result ? observe(result.digest, (_t, rank) => (rank ? `Customer ${rank}` : 'A customer')) : []

  return (
    <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-gray-800 sm:p-6">
      <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Add internal data</h2>
      <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
        Choose your exports. They are read in this browser and are not uploaded. You will see exactly what leaves before anything is sent.
      </p>

      <div className="mt-5 grid gap-4 md:grid-cols-3">
        {DATASETS.map(ds => {
          const slot = slots[ds.id]
          const p = parsed[ds.id]
          const personal = slot ? sensitiveHeaders(slot.headers) : []
          return (
            <div key={ds.id} className="rounded-xl border border-gray-200 p-4 dark:border-white/10">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-gray-900 dark:text-white">{ds.title}</h3>
                {slot && <button type="button" onClick={() => remove(ds.id)} className="text-xs text-gray-400 hover:text-gray-700 dark:hover:text-gray-200">Remove</button>}
              </div>
              <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{ds.hint}</p>

              {!slot ? (
                <label className="mt-3 flex cursor-pointer flex-col items-center rounded-lg border-2 border-dashed border-gray-200 px-3 py-6 text-center text-sm text-gray-500 hover:border-blue-300 hover:text-blue-600 dark:border-white/10">
                  <span className="font-medium">Choose a CSV or Excel file</span>
                  <input type="file" accept=".csv,.xlsx,.xls" className="sr-only" onChange={e => onFile(ds.id, e.target.files?.[0])} />
                </label>
              ) : (
                <div className="mt-3 space-y-2 text-xs">
                  <p className="truncate font-medium text-gray-700 dark:text-gray-200">{slot.fileName}</p>
                  {FIELD_LABELS.map(f => (
                    <label key={f.key} className="block">
                      <span className="text-gray-500 dark:text-gray-400">{f.label}{f.required ? ' *' : ''}</span>
                      <select
                        value={slot.mapping[f.key] ?? ''}
                        onChange={e => setMapping(ds.id, f.key, e.target.value)}
                        className="mt-0.5 w-full rounded-md border border-gray-200 bg-white px-2 py-1.5 text-xs text-gray-800 dark:border-white/10 dark:bg-gray-900 dark:text-gray-100"
                      >
                        <option value="">{f.required ? 'Choose a column' : 'Not used'}</option>
                        {slot.headers.map(h => <option key={h} value={h}>{h}</option>)}
                      </select>
                    </label>
                  ))}
                  {p && (
                    <p className="rounded-md bg-gray-50 px-2 py-1.5 text-gray-600 dark:bg-white/5 dark:text-gray-300">
                      {p.rows.length.toLocaleString()} lines read{p.skipped ? `, ${p.skipped.toLocaleString()} skipped (no customer or amount)` : ''}.
                      {p.ignoredColumns.length ? ` ${p.ignoredColumns.length} other column${p.ignoredColumns.length === 1 ? '' : 's'} ignored.` : ''}
                    </p>
                  )}
                  {personal.length > 0 && (
                    <p className="rounded-md bg-amber-50 px-2 py-1.5 text-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                      Looks like personal or contact data, never read: {personal.join(', ')}.
                    </p>
                  )}
                </div>
              )}
              {errors[ds.id] && <p className="mt-2 text-xs text-red-600">{errors[ds.id]}</p>}
            </div>
          )
        })}
      </div>

      {ready && !result && (
        <div className="mt-6 rounded-xl bg-slate-50 p-4 dark:bg-white/5">
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white">{creating ? 'Create your passphrase' : 'Enter your passphrase'}</h3>
          <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
            {creating
              ? 'It encrypts your customer names in this browser. Only you hold it: it is never sent anywhere, and nobody, including us, can recover it.'
              : 'It opens your encrypted customer list in this browser so new customers can be added and labels stay consistent.'}
          </p>
          <div className="mt-3 grid gap-2 sm:max-w-md">
            <input type="password" autoComplete="off" value={passphrase} onChange={e => setPassphrase(e.target.value)} placeholder="Passphrase" className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm dark:border-white/10 dark:bg-gray-900" />
            {creating && (
              <>
                <input type="password" autoComplete="off" value={confirm} onChange={e => setConfirm(e.target.value)} placeholder="Repeat passphrase" className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm dark:border-white/10 dark:bg-gray-900" />
                <label className="flex items-start gap-2 text-xs text-gray-600 dark:text-gray-300">
                  <input type="checkbox" checked={understood} onChange={e => setUnderstood(e.target.checked)} className="mt-0.5" />
                  I understand that if I lose this passphrase the customer names cannot be recovered. My digests will still work, with coded labels.
                </label>
              </>
            )}
            {watchList.length > 0 && (
              <label className="flex items-start gap-2 text-xs text-gray-600 dark:text-gray-300">
                <input type="checkbox" checked={tagWatch} onChange={e => setTagWatch(e.target.checked)} className="mt-0.5" />
                Mark customers that are on my watch list ({watchList.slice(0, 4).join(', ')}{watchList.length > 4 ? '…' : ''}) so insights can connect them to news about them. Other customers stay coded.
              </label>
            )}
          </div>
          <button type="button" onClick={prepare} disabled={busy !== null} className="mt-4 rounded-lg bg-gray-900 px-4 py-2 text-sm font-semibold text-white hover:bg-gray-700 disabled:opacity-60 dark:bg-white dark:text-gray-900">
            {busy === 'preparing' ? 'Working…' : 'Prepare digest'}
          </button>
        </div>
      )}

      {result && (
        <div className="mt-6 grid gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 dark:border-emerald-800/40 dark:bg-emerald-900/10">
            <h3 className="text-sm font-semibold text-emerald-900 dark:text-emerald-200">What leaves this computer</h3>
            <ul className="mt-2 space-y-1.5 text-sm text-gray-700 dark:text-gray-200">
              {observations.length === 0 && <li>Trend and share bands only.</li>}
              {observations.map((o, i) => <li key={i}>• {o.text}</li>)}
            </ul>
            <p className="mt-3 text-xs text-gray-600 dark:text-gray-300">
              Only band labels such as &ldquo;10-15%&rdquo; and coded labels such as &ldquo;c_9a07…&rdquo; are sent, plus your customer list encrypted with your passphrase.
            </p>
            <button type="button" onClick={() => setShowJson(v => !v)} className="mt-2 text-xs font-semibold text-emerald-800 hover:underline dark:text-emerald-300">
              {showJson ? 'Hide' : 'Show'} the exact data that will be sent
            </button>
            {showJson && (
              <pre className="mt-2 max-h-72 overflow-auto rounded-lg bg-white p-3 text-[11px] leading-snug text-gray-700 dark:bg-gray-900 dark:text-gray-200">{JSON.stringify(result.digest, null, 2)}</pre>
            )}
          </div>
          <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 dark:border-white/10 dark:bg-white/5">
            <h3 className="text-sm font-semibold text-gray-900 dark:text-white">What stays here</h3>
            <ul className="mt-2 space-y-1.5 text-sm text-gray-600 dark:text-gray-300">
              <li>• Your files and every line in them.</li>
              <li>• All amounts and exact figures.</li>
              <li>• The {result.stats.customers.toLocaleString()} customer names{result.stats.segments ? `, ${result.stats.segments} product lines` : ''}{result.stats.regions ? ` and ${result.stats.regions} regions` : ''} (stored only encrypted with your passphrase).</li>
              <li>• Every other column, including anything about employees or users.</li>
            </ul>
            {result.stats.watchMatches.length > 0 && (
              <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">Marked with a watch-list name: {result.stats.watchMatches.join(', ')}.</p>
            )}
            <div className="mt-4 flex gap-2">
              <button type="button" onClick={send} disabled={busy !== null} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60">
                {busy === 'sending' ? 'Sending…' : 'Send digest'}
              </button>
              <button type="button" onClick={() => setResult(null)} disabled={busy !== null} className="rounded-lg border border-gray-200 px-4 py-2 text-sm text-gray-600 hover:text-gray-900 dark:border-white/10 dark:text-gray-300">Back</button>
            </div>
          </div>
        </div>
      )}

      {message && <p role="status" className="mt-4 rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-800 dark:bg-blue-900/20 dark:text-blue-200">{message}</p>}
    </section>
  )
}
