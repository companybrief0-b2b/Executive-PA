// From rows (revenue, bookings, backlog) to the digest. Runs where the data is: in the
// browser for an upload, in the connector for Priority. It reads amounts and names, and
// writes only bands and coded labels, so what it returns is safe to send.

import {
  growthBand, shareBand, ratioBand, coverageBand, countBand, concentrationLevel,
  type GrowthBand,
} from './bands'
import { normalizeName } from './parse'
import type { CustomerFact, DatasetRows, Digest, GroupFact, Row } from './types'

export interface DigestOptions {
  asOf: Date
  /** Coded label for a normalised customer name ("c_" + 12 hex), made from the vault key. */
  customerToken: (normalized: string) => string
  /** Coded label for a segment or region. */
  groupToken: (kind: 'segment' | 'region', normalized: string) => string
  /** A name from the company's watch list when the customer matches one, else null. */
  watch?: (customerName: string) => string | null
  /** How many top customers to describe. */
  topN?: number
  /** Fewer active customers than this and no single customer is described. */
  minCustomers?: number
}

type QMap = Map<number, number>

const qIndex = (d: Date) => d.getUTCFullYear() * 4 + Math.floor(d.getUTCMonth() / 3)
const qLabel = (q: number) => `${Math.floor(q / 4)}-Q${(q % 4) + 1}`
const day = (d: Date) => d.toISOString().slice(0, 10)

function add(map: QMap, q: number, amount: number) { map.set(q, (map.get(q) ?? 0) + amount) }
function sum(map: QMap, from: number, to: number) { let s = 0; for (let q = from; q <= to; q++) s += map.get(q) ?? 0; return s }
function hasAll(map: QMap, from: number, to: number) { for (let q = from; q <= to; q++) if (!map.has(q)) return false; return true }

/** Change from b to a as a fraction, or undefined when it cannot be meaningful (no base). */
function change(a: number, b: number): number | undefined {
  return b > 0 && a >= 0 ? (a - b) / b : undefined
}
const band = (c: number | undefined): GrowthBand | undefined => (c === undefined ? undefined : growthBand(c))

interface Customer {
  name: string
  rev: QMap
  book: QMap
  backlog: number
}

interface Group {
  rev: QMap
}

function strip<T>(obj: T): T {
  if (Array.isArray(obj)) return obj.map(strip) as unknown as T
  if (obj && typeof obj === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) if (v !== undefined) out[k] = strip(v)
    return out as T
  }
  return obj
}

export function computeDigest(data: DatasetRows, opts: DigestOptions): Digest {
  const topN = opts.topN ?? 5
  const minCustomers = opts.minCustomers ?? 5
  const asOfQ = qIndex(opts.asOf)

  const customers = new Map<string, Customer>()
  const segments = new Map<string, Group>()
  const regions = new Map<string, Group>()
  const revTotal: QMap = new Map()
  const bookTotal: QMap = new Map()
  let backlogTotal = 0
  let backlogDated = 0, backlogDue = 0, backlogRows = 0

  const cust = (row: Row): Customer => {
    const key = normalizeName(row.customer)
    let c = customers.get(key)
    if (!c) { c = { name: row.customer, rev: new Map(), book: new Map(), backlog: 0 }; customers.set(key, c) }
    return c
  }
  const group = (m: Map<string, Group>, name: string | null | undefined): Group | null => {
    const key = name ? normalizeName(name) : ''
    if (!key) return null
    let g = m.get(key)
    if (!g) { g = { rev: new Map() }; m.set(key, g) }
    return g
  }

  for (const r of data.revenue ?? []) {
    if (!r.date) continue
    const q = qIndex(r.date)
    add(cust(r).rev, q, r.amount); add(revTotal, q, r.amount)
    const s = group(segments, r.segment); if (s) add(s.rev, q, r.amount)
    const g = group(regions, r.region); if (g) add(g.rev, q, r.amount)
  }
  for (const r of data.bookings ?? []) {
    if (!r.date) continue
    const q = qIndex(r.date)
    add(cust(r).book, q, r.amount); add(bookTotal, q, r.amount)
  }
  const cutoff = opts.asOf.getTime() + 90 * 86_400_000
  for (const r of data.backlog ?? []) {
    cust(r).backlog += r.amount
    backlogTotal += r.amount
    backlogRows++
    if (r.date) { backlogDated++; if (r.date.getTime() <= cutoff) backlogDue += r.amount }
  }

  // The latest complete quarter the data runs to.
  const lastDataQ = Math.max(...[...revTotal.keys(), ...bookTotal.keys()], -Infinity)
  const hasQuarters = Number.isFinite(lastDataQ)
  const lq = hasQuarters ? Math.min(lastDataQ, asOfQ - 1) : asOfQ - 1

  const digest: Digest = {
    version: 1,
    as_of: day(opts.asOf),
    window: {
      latest_quarter: qLabel(lq),
      quarters_available: Math.min(40, [...revTotal.keys()].filter(q => q <= lq).length),
    },
  }

  // ── Revenue and bookings trends ───────────────────────────────────────────
  const trends = (m: QMap) => {
    const cur = m.get(lq) ?? 0
    return {
      qoq: m.has(lq) && m.has(lq - 1) ? band(change(cur, m.get(lq - 1) ?? 0)) : undefined,
      yoy: m.has(lq) && m.has(lq - 4) ? band(change(cur, m.get(lq - 4) ?? 0)) : undefined,
      ltm_growth: hasAll(m, lq - 3, lq) && hasAll(m, lq - 7, lq - 4) ? band(change(sum(m, lq - 3, lq), sum(m, lq - 7, lq - 4))) : undefined,
    }
  }
  if (revTotal.size) digest.revenue = trends(revTotal)
  if (bookTotal.size) digest.bookings = trends(bookTotal)

  // ── Book-to-bill ──────────────────────────────────────────────────────────
  if (revTotal.size && bookTotal.size) {
    const lastQuarter = revTotal.has(lq) && bookTotal.has(lq) && (revTotal.get(lq) ?? 0) > 0
      ? ratioBand((bookTotal.get(lq) ?? 0) / (revTotal.get(lq) ?? 1)) : undefined
    const ltmOk = hasAll(revTotal, lq - 3, lq) && hasAll(bookTotal, lq - 3, lq) && sum(revTotal, lq - 3, lq) > 0
    const ltm = ltmOk ? ratioBand(sum(bookTotal, lq - 3, lq) / sum(revTotal, lq - 3, lq)) : undefined
    let below = 0
    for (let q = lq; q > lq - 4; q--) {
      if (!revTotal.has(q) || !bookTotal.has(q)) break
      if ((bookTotal.get(q) ?? 0) < (revTotal.get(q) ?? 0)) below++; else break
    }
    digest.book_to_bill = { last_quarter: lastQuarter, ltm, quarters_below_1: below }
  }

  // ── Backlog ───────────────────────────────────────────────────────────────
  if (backlogRows > 0 && backlogTotal > 0) {
    let coverage
    const monthly = revTotal.has(lq) && revTotal.has(lq - 1) ? (revTotal.get(lq)! + revTotal.get(lq - 1)!) / 6
      : revTotal.has(lq) ? revTotal.get(lq)! / 3 : 0
    if (monthly > 0) coverage = coverageBand(backlogTotal / monthly)
    const due = backlogDated / backlogRows >= 0.5 && backlogTotal > 0 ? shareBand(Math.min(1, backlogDue / backlogTotal)) : undefined
    digest.backlog = { coverage, due_within_90_days: due }
  }

  // ── Customers ─────────────────────────────────────────────────────────────
  const ltm = (c: Customer) => sum(c.rev, lq - 3, lq)
  const prior = (c: Customer) => sum(c.rev, lq - 7, lq - 4)
  const all = [...customers.entries()].map(([key, c]) => ({ key, c }))
  const totalLtm = all.reduce((s, { c }) => s + Math.max(0, ltm(c)), 0)
  const active = all.filter(({ c }) => ltm(c) > 0).sort((a, b) => ltm(b.c) - ltm(a.c))

  if (totalLtm > 0 && active.length > 0) {
    const share = (v: number) => v / totalLtm
    const sumTop = (n: number) => active.slice(0, n).reduce((s, { c }) => s + share(ltm(c)), 0)
    const hhi = active.reduce((s, { c }) => s + share(ltm(c)) ** 2, 0)
    digest.concentration = {
      top1: shareBand(sumTop(1)),
      top3: shareBand(sumTop(3)),
      top5: shareBand(sumTop(5)),
      level: concentrationLevel(hhi),
      customers: countBand(active.length),
    }

    const suppressed = active.length < minCustomers
    // A trend or a "new" flag is only claimed when the year before is fully in the data;
    // otherwise a missing year would look like growth.
    const fullRev = hasAll(revTotal, lq - 7, lq)
    const fullBook = hasAll(bookTotal, lq - 7, lq)
    const describe = ({ key, c }: { key: string; c: Customer }, rank: number): CustomerFact => {
      const flags: CustomerFact['flags'] = []
      if (fullRev && prior(c) <= 0 && ltm(c) > 0) flags.push('new')
      const recent = (c.rev.get(lq) ?? 0) + (c.rev.get(lq - 1) ?? 0)
      const before = (c.rev.get(lq - 2) ?? 0) + (c.rev.get(lq - 3) ?? 0)
      if (hasAll(revTotal, lq - 3, lq) && before > 0 && recent < 0.5 * before) flags.push('lapsing')
      const bookLtm = sum(c.book, lq - 3, lq), bookPrior = sum(c.book, lq - 7, lq - 4)
      const watch = opts.watch ? opts.watch(c.name) : null
      return {
        token: opts.customerToken(key),
        rank,
        share: shareBand(share(ltm(c))),
        revenue_trend: fullRev ? band(change(ltm(c), prior(c))) : undefined,
        bookings_trend: fullBook && bookPrior > 0 ? band(change(bookLtm, bookPrior)) : undefined,
        backlog_share: backlogTotal > 0 && c.backlog > 0 ? shareBand(c.backlog / backlogTotal) : undefined,
        ...(watch ? { watch } : {}),
        flags,
      }
    }
    // The top customers, plus any watch-list customer further down (its exposure matters
    // when news about it arrives, even if it is small).
    const topSet = active.slice(0, topN)
    const watched = opts.watch ? active.slice(topN).filter(x => opts.watch!(x.c.name)).slice(0, 10) : []
    const top: CustomerFact[] = suppressed ? [] : [...topSet, ...watched].map(x => describe(x, active.indexOf(x) + 1))

    // Customers that bought in the prior year and nothing in the last two quarters.
    const lapsed = !fullRev ? [] : all.filter(({ c }) => prior(c) > 0 && (c.rev.get(lq) ?? 0) <= 0 && (c.rev.get(lq - 1) ?? 0) <= 0)
    const priorTotal = all.reduce((s, { c }) => s + Math.max(0, prior(c)), 0)
    digest.customers = {
      suppressed,
      top,
      ...(lapsed.length && priorTotal > 0
        ? { lapsed: { count: countBand(lapsed.length), prior_share: shareBand(lapsed.reduce((s, { c }) => s + prior(c), 0) / priorTotal) } }
        : {}),
    }
  }

  // ── Mix by segment and region ─────────────────────────────────────────────
  const mix = (kind: 'segment' | 'region', groups: Map<string, Group>): GroupFact[] | undefined => {
    const list = [...groups.entries()].map(([key, g]) => ({ key, g, v: sum(g.rev, lq - 3, lq) })).filter(x => x.v > 0)
    if (list.length < 2 || totalLtm <= 0) return undefined
    return list.sort((a, b) => b.v - a.v).slice(0, 3).map(({ key, g, v }) => ({
      token: opts.groupToken(kind, key),
      share: shareBand(v / totalLtm),
      trend: hasAll(revTotal, lq - 7, lq) ? band(change(v, sum(g.rev, lq - 7, lq - 4))) : undefined,
    }))
  }
  const segs = mix('segment', segments), regs = mix('region', regions)
  if (segs || regs) digest.mix = { segments: segs, regions: regs }

  return strip(digest)
}

/** Every normalised customer, segment and region name in the data, so tokens can be made before computing. */
export function namesIn(data: DatasetRows): { customers: Map<string, string>; segments: Map<string, string>; regions: Map<string, string> } {
  const customers = new Map<string, string>(), segments = new Map<string, string>(), regions = new Map<string, string>()
  for (const rows of Object.values(data)) {
    for (const r of rows ?? []) {
      const c = normalizeName(r.customer); if (c && !customers.has(c)) customers.set(c, r.customer)
      const s = r.segment ? normalizeName(r.segment) : ''; if (s && !segments.has(s)) segments.set(s, r.segment as string)
      const g = r.region ? normalizeName(r.region) : ''; if (g && !regions.has(g)) regions.set(g, r.region as string)
    }
  }
  return { customers, segments, regions }
}
