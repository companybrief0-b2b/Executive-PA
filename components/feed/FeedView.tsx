'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { groupByEvent } from '@/lib/feed/core'

// "For you": the articles that matter to this company, newest first, one card per
// event. Each card says why it matters; the reader can save, hide, or ask for more or
// less like it, and the next collection takes that into account.

export interface FeedItemView {
  id: string
  url: string
  title: string
  publisher: string | null
  published_on: string | null
  image_url: string | null
  entity: string | null
  entity_type: string | null
  summary: string | null
  why_it_matters: string | null
  roles: string[]
  importance: number
  event_key: string | null
  found_at: string
}

export interface LastRun {
  status: 'running' | 'complete' | 'failed'
  started_at: string
  finished_at: string | null
  added: number | null
}

type Reaction = 'save' | 'hide' | 'more' | 'less' | 'open'

const TOPICS = [
  { id: 'all', label: 'All' },
  { id: 'company', label: 'Your company' },
  { id: 'competitor', label: 'Competitors' },
  { id: 'customer', label: 'Customers' },
  { id: 'industry', label: 'Technology' },
  { id: 'regulation', label: 'Regulation' },
  { id: 'supplier', label: 'Suppliers' },
  { id: 'saved', label: 'Saved' },
] as const
type Topic = typeof TOPICS[number]['id']

const ROLES = ['Everyone', 'CEO', 'CFO', 'COO', 'CTO', 'CMO', 'Sales', 'HR'] as const

const ENTITY_STYLE: Record<string, string> = {
  company:    'bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300',
  competitor: 'bg-orange-50 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300',
  customer:   'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300',
  industry:   'bg-violet-50 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300',
  regulation: 'bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
  supplier:   'bg-slate-100 text-slate-700 dark:bg-white/10 dark:text-slate-300',
}

const PUBLISHER_COLORS = ['bg-sky-600', 'bg-emerald-600', 'bg-violet-600', 'bg-amber-600', 'bg-rose-600', 'bg-teal-600', 'bg-indigo-600', 'bg-slate-600']

function publisherColor(name: string): string {
  let h = 0
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return PUBLISHER_COLORS[h % PUBLISHER_COLORS.length]
}

function dayOf(item: FeedItemView): string {
  return item.published_on ?? item.found_at.slice(0, 10)
}

function dayLabel(day: string, now: Date): string {
  const today = now.toISOString().slice(0, 10)
  const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10)
  if (day >= today) return 'Today'
  if (day === yesterday) return 'Yesterday'
  const d = new Date(`${day}T12:00:00Z`)
  const ageDays = (now.getTime() - d.getTime()) / 86_400_000
  if (ageDays < 7) return d.toLocaleDateString('en-GB', { weekday: 'long' })
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })
}

function ago(iso: string, now: Date): string {
  const mins = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 60_000))
  if (mins < 2) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  return `${days} day${days === 1 ? '' : 's'} ago`
}

// ── Icons ─────────────────────────────────────────────────────────────────────

const Icon = {
  bookmark: (filled: boolean) => (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.8}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M17.6 3.3H6.4A1.4 1.4 0 0 0 5 4.7v16l7-4.4 7 4.4v-16a1.4 1.4 0 0 0-1.4-1.4Z" />
    </svg>
  ),
  up: (filled: boolean) => (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.8}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M7 10v11H4V10h3Zm0 0 4-7a2 2 0 0 1 3 2l-1 5h5.5a2 2 0 0 1 2 2.3l-1.2 7A2 2 0 0 1 17.3 21H7" />
    </svg>
  ),
  down: (filled: boolean) => (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.8}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M17 14V3h3v11h-3Zm0 0-4 7a2 2 0 0 1-3-2l1-5H5.5a2 2 0 0 1-2-2.3l1.2-7A2 2 0 0 1 6.7 3H17" />
    </svg>
  ),
  hide: (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 6l12 12M18 6 6 18" />
    </svg>
  ),
  refresh: (spinning: boolean) => (
    <svg className={`h-4 w-4 ${spinning ? 'animate-spin' : ''}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8}>
      <path strokeLinecap="round" strokeLinejoin="round" d="M20 11a8 8 0 0 0-14.9-3M4 4v4h4m-4 5a8 8 0 0 0 14.9 3M20 20v-4h-4" />
    </svg>
  ),
}

// ── One card ─────────────────────────────────────────────────────────────────

function Publisher({ item, now }: { item: FeedItemView; now: Date }) {
  const name = item.publisher || (() => { try { return new URL(item.url).hostname.replace(/^www\./, '') } catch { return 'Source' } })()
  const when = item.published_on ? dayLabel(item.published_on, now) : ago(item.found_at, now)
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
      <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white ${publisherColor(name)}`} aria-hidden>
        {name.charAt(0).toUpperCase()}
      </span>
      <span className="truncate font-medium text-gray-700 dark:text-gray-300">{name}</span>
      <span aria-hidden>·</span>
      <span className="shrink-0">{when}</span>
    </div>
  )
}

function Thumb({ src, large }: { src: string; large: boolean }) {
  const [broken, setBroken] = useState(false)
  if (broken) return null
  return (
    // Article pictures come from many publishers' servers, so a plain img is used.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className={large
        ? 'aspect-[16/9] w-full object-cover'
        : 'h-24 w-24 shrink-0 rounded-xl object-cover sm:h-28 sm:w-36'}
    />
  )
}

function ActionButton({
  label, active, onClick, children, tone = 'default',
}: { label: string; active?: boolean; onClick: () => void; children: React.ReactNode; tone?: 'default' | 'save' }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      title={label}
      className={`flex h-8 w-8 items-center justify-center rounded-full transition-colors ${
        active
          ? tone === 'save' ? 'bg-blue-50 text-blue-600 dark:bg-blue-900/30 dark:text-blue-300' : 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
          : 'text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-white/10 dark:hover:text-gray-200'
      }`}
    >
      {children}
    </button>
  )
}

function FeedCard({
  lead, more, hero, now, companyName, reacted, onReact,
}: {
  lead: FeedItemView
  more: FeedItemView[]
  hero: boolean
  now: Date
  companyName: string
  reacted: (id: string, r: Reaction) => boolean
  onReact: (id: string, r: Reaction, on: boolean) => void
}) {
  const [showMore, setShowMore] = useState(false)
  const id = lead.id
  const open = () => onReact(id, 'open', true)

  if (reacted(id, 'hide')) {
    return (
      <div className="flex items-center justify-between rounded-2xl border border-dashed border-gray-200 px-5 py-3 text-sm text-gray-500 dark:border-white/10 dark:text-gray-400">
        <span>Hidden. You will see less like this.</span>
        <button type="button" onClick={() => onReact(id, 'hide', false)} className="font-semibold text-blue-600 hover:underline dark:text-blue-400">Undo</button>
      </div>
    )
  }

  const badge = lead.importance >= 5
    ? { text: 'Must read', cls: 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300' }
    : lead.importance === 4 ? { text: 'Important', cls: 'bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300' } : null

  const body = (
    <div className="min-w-0 flex-1">
      <Publisher item={lead} now={now} />
      <a href={lead.url} target="_blank" rel="noopener noreferrer" onClick={open} className="group mt-2 block">
        <h3 className={`font-semibold leading-snug tracking-tight text-gray-900 group-hover:text-blue-700 dark:text-white dark:group-hover:text-blue-300 ${hero ? 'text-xl sm:text-2xl' : 'text-base sm:text-[17px]'}`}>
          {lead.title}
        </h3>
      </a>
      {hero && lead.summary && <p className="mt-2 text-sm leading-relaxed text-gray-600 dark:text-gray-300">{lead.summary}</p>}
    </div>
  )

  return (
    <article className="overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm transition-shadow hover:shadow-md dark:border-white/10 dark:bg-gray-800">
      {hero && lead.image_url && (
        <a href={lead.url} target="_blank" rel="noopener noreferrer" onClick={open} tabIndex={-1} aria-hidden className="block">
          <Thumb src={lead.image_url} large />
        </a>
      )}
      <div className="p-4 sm:p-5">
        <div className="flex gap-4">
          {body}
          {!hero && lead.image_url && (
            <a href={lead.url} target="_blank" rel="noopener noreferrer" onClick={open} tabIndex={-1} aria-hidden>
              <Thumb src={lead.image_url} large={false} />
            </a>
          )}
        </div>

        {lead.why_it_matters && (
          <p className="mt-3 border-l-2 border-blue-500 pl-3 text-sm leading-relaxed text-gray-700 dark:text-gray-300">
            <span className="font-semibold text-gray-900 dark:text-white">For {companyName}: </span>
            {lead.why_it_matters}
          </p>
        )}

        {more.length > 0 && (
          <div className="mt-3">
            <button
              type="button"
              onClick={() => setShowMore(v => !v)}
              aria-expanded={showMore}
              className="text-xs font-semibold text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200"
            >
              {showMore ? 'Hide other coverage' : `${more.length} more source${more.length === 1 ? '' : 's'} on this`}
            </button>
            {showMore && (
              <ul className="mt-2 space-y-1.5">
                {more.map(m => (
                  <li key={m.id} className="text-sm">
                    <a href={m.url} target="_blank" rel="noopener noreferrer" onClick={() => onReact(m.id, 'open', true)} className="text-gray-700 hover:text-blue-700 hover:underline dark:text-gray-300">
                      <span className="font-medium">{m.publisher ?? 'Source'}:</span> {m.title}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="mt-3 flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {badge && <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${badge.cls}`}>{badge.text}</span>}
            {lead.entity && (
              <span className={`max-w-[14rem] truncate rounded-full px-2 py-0.5 text-[11px] font-medium ${ENTITY_STYLE[lead.entity_type ?? ''] ?? ENTITY_STYLE.supplier}`}>
                {lead.entity}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <ActionButton label={reacted(id, 'save') ? 'Saved' : 'Save'} tone="save" active={reacted(id, 'save')} onClick={() => onReact(id, 'save', !reacted(id, 'save'))}>
              {Icon.bookmark(reacted(id, 'save'))}
            </ActionButton>
            <ActionButton label="More like this" active={reacted(id, 'more')} onClick={() => onReact(id, 'more', !reacted(id, 'more'))}>
              {Icon.up(reacted(id, 'more'))}
            </ActionButton>
            <ActionButton label="Less like this" active={reacted(id, 'less')} onClick={() => onReact(id, 'less', !reacted(id, 'less'))}>
              {Icon.down(reacted(id, 'less'))}
            </ActionButton>
            <ActionButton label="Hide" onClick={() => onReact(id, 'hide', true)}>{Icon.hide}</ActionButton>
          </div>
        </div>
      </div>
    </article>
  )
}

// ── Page ─────────────────────────────────────────────────────────────────────

export default function FeedView({
  companyName, items, reactions, lastRun, nowIso,
}: {
  /** The server's clock, so dates read the same on the server and in the browser. */
  nowIso: string
  companyName: string
  items: FeedItemView[]
  reactions: Record<string, string[]>
  lastRun: LastRun | null
}) {
  const router = useRouter()
  const now = useMemo(() => new Date(nowIso), [nowIso])
  const [topic, setTopic] = useState<Topic>('all')
  const [role, setRole] = useState<typeof ROLES[number]>('Everyone')
  const [mine, setMine] = useState<Record<string, Set<Reaction>>>(() =>
    Object.fromEntries(Object.entries(reactions).map(([k, v]) => [k, new Set(v as Reaction[])])),
  )
  const [refreshing, setRefreshing] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const reacted = (id: string, r: Reaction) => mine[id]?.has(r) ?? false

  function onReact(id: string, r: Reaction, on: boolean) {
    setMine(prev => {
      const next = { ...prev, [id]: new Set(prev[id] ?? []) }
      if (on) {
        next[id].add(r)
        if (r === 'more') next[id].delete('less')
        if (r === 'less') next[id].delete('more')
      } else next[id].delete(r)
      return next
    })
    fetch('/api/feed/react', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ itemId: id, reaction: r, on }),
      keepalive: true,
    }).catch(() => { /* the tick stays; it is retried on the next action */ })
  }

  async function refresh() {
    setRefreshing(true)
    setNotice('Searching the web for news about your competitors, customers and markets. This takes about a minute.')
    try {
      const res = await fetch('/api/feed/collect', { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.status === 'complete') {
        setNotice(data.added > 0 ? `${data.added} new article${data.added === 1 ? '' : 's'} added.` : 'Nothing new since the last refresh.')
        router.refresh()
      } else {
        setNotice(data.message ?? data.error ?? 'Could not refresh the feed. Please try again later.')
      }
    } catch {
      setNotice('Could not reach the server. Please try again.')
    }
    setRefreshing(false)
  }

  // Ranking: newest day first; within a day, importance adjusted by what the reader asked for.
  const entityTaste = useMemo(() => {
    const taste = new Map<string, number>()
    for (const item of items) {
      if (!item.entity) continue
      const r = mine[item.id]
      if (!r) continue
      const delta = (r.has('more') || r.has('save') ? 1 : 0) - (r.has('less') ? 2 : 0) - (r.has('hide') ? 1 : 0)
      if (delta) taste.set(item.entity, (taste.get(item.entity) ?? 0) + delta)
    }
    return taste
  }, [items, mine])

  const visible = useMemo(() => items.filter(item => {
    if (topic === 'saved') return mine[item.id]?.has('save')
    if (topic !== 'all' && item.entity_type !== topic) return false
    if (role !== 'Everyone' && item.roles.length > 0 && !item.roles.includes(role)) return false
    return true
  }), [items, topic, role, mine])

  // One ranked list. Importance leads, freshness breaks ties (a must-read from yesterday
  // beats a minor item from today), and what the reader asked for nudges it up or down.
  const groups = useMemo(() => {
    const ageDays = (i: FeedItemView) =>
      Math.max(0, (now.getTime() - new Date(`${dayOf(i)}T12:00:00Z`).getTime()) / 86_400_000)
    const score = (i: FeedItemView) =>
      i.importance * 10 + Math.max(0, 10 - ageDays(i) * 2) + Math.max(-3, Math.min(2, entityTaste.get(i.entity ?? '') ?? 0)) * 8
    return groupByEvent([...visible].sort((x, y) => score(y) - score(x)))
  }, [visible, entityTaste, now])

  const total = groups.length
  const updated = lastRun?.finished_at ? `Updated ${ago(lastRun.finished_at, now)}` : lastRun?.status === 'running' ? 'Updating now' : 'Not updated yet'

  return (
    <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6 sm:py-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-gray-400 dark:text-gray-500">
            {now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}
          </p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight text-gray-900 dark:text-white">For you</h1>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
            News that affects {companyName}: competitors, customers, technology and regulation. {updated}.
          </p>
        </div>
        <button
          type="button"
          onClick={refresh}
          disabled={refreshing}
          className="flex items-center gap-2 rounded-full border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-gray-700 shadow-sm hover:border-gray-300 hover:text-gray-900 disabled:opacity-60 dark:border-white/10 dark:bg-gray-800 dark:text-gray-200"
        >
          {Icon.refresh(refreshing)}
          {refreshing ? 'Searching…' : 'Refresh'}
        </button>
      </header>

      {notice && (
        <p role="status" className="mt-4 rounded-xl bg-blue-50 px-4 py-3 text-sm text-blue-800 dark:bg-blue-900/20 dark:text-blue-200">{notice}</p>
      )}

      <div className="sticky top-0 z-10 -mx-4 mt-5 border-b border-gray-200/70 bg-slate-100/90 px-4 py-3 backdrop-blur dark:border-white/10 dark:bg-gray-950/90 sm:-mx-6 sm:px-6">
        <div className="flex items-center gap-3">
          <nav aria-label="Topics" className="flex min-w-0 flex-1 gap-2 overflow-x-auto pr-6 [scrollbar-width:none] [mask-image:linear-gradient(to_right,black_88%,transparent)]">
            {TOPICS.map(t => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTopic(t.id)}
                aria-pressed={topic === t.id}
                className={`shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors ${
                  topic === t.id
                    ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                    : 'bg-white text-gray-600 hover:text-gray-900 dark:bg-gray-800 dark:text-gray-300 dark:hover:text-white'
                }`}
              >
                {t.label}
              </button>
            ))}
          </nav>
          <label className="flex shrink-0 items-center gap-1.5 text-sm text-gray-500 dark:text-gray-400">
            <span className="hidden sm:inline">For</span>
            <select
              value={role}
              onChange={e => setRole(e.target.value as typeof ROLES[number])}
              className="rounded-full border border-gray-200 bg-white py-1.5 pl-3 pr-7 text-sm text-gray-700 dark:border-white/10 dark:bg-gray-800 dark:text-gray-200"
            >
              {ROLES.map(r => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>
        </div>
      </div>

      {total === 0 ? (
        <div className="mt-10 rounded-2xl border border-dashed border-gray-300 p-10 text-center dark:border-white/10">
          <p className="text-base font-semibold text-gray-900 dark:text-white">
            {items.length === 0 ? 'Your feed is empty' : topic === 'saved' ? 'Nothing saved yet' : 'Nothing here for this filter'}
          </p>
          <p className="mx-auto mt-1 max-w-md text-sm text-gray-500 dark:text-gray-400">
            {items.length === 0
              ? 'Refresh to search the web for this week’s news about your competitors, customers and products.'
              : topic === 'saved' ? 'Use the bookmark on any article to keep it here.' : 'Try another topic or show articles for everyone.'}
          </p>
        </div>
      ) : (
        <div className="mt-6 space-y-4">
          {groups.map((g, i) => (
            <FeedCard
              key={g.lead.id}
              lead={g.lead}
              more={g.more}
              hero={i === 0 && !!g.lead.image_url}
              now={now}
              companyName={companyName}
              reacted={reacted}
              onReact={onReact}
            />
          ))}
          <p className="pb-6 pt-4 text-center text-xs text-gray-400 dark:text-gray-500">
            Your feed learns from what you save, hide and rate. Articles from the last 30 days.
          </p>
        </div>
      )}
    </div>
  )
}
