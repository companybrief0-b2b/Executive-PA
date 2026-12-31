// Plain-English observations from a digest, by fixed rules. No model is involved: the
// sentences are built from band labels, so they can only say what the bands say.

import type { Digest } from './types'

export interface Observation {
  /** 'watch' needs attention, 'good' is a strength, 'note' is context. */
  tone: 'watch' | 'good' | 'note'
  text: string
}

const isDown = (b?: string) => !!b && b.startsWith('down')
const isDownMore = (b?: string) => !!b && (b.startsWith('down 10') || b.startsWith('down 15') || b.startsWith('down more'))
const isUp = (b?: string) => !!b && b.startsWith('up')

/** `name` turns a coded label into text: the customer's name when unlocked, else "Customer 3". */
export function observe(d: Digest, name: (token: string, rank?: number) => string): Observation[] {
  const out: Observation[] = []

  if (d.revenue?.yoy || d.revenue?.ltm_growth) {
    const b = d.revenue.ltm_growth ?? d.revenue.yoy
    out.push({ tone: isDown(b) ? 'watch' : isUp(b) ? 'good' : 'note', text: `Revenue over the last twelve months is ${b === 'flat (within 2%)' ? 'flat' : b} compared with the year before.` })
  }

  if (d.book_to_bill) {
    const below = d.book_to_bill.quarters_below_1 ?? 0
    const ratio = d.book_to_bill.last_quarter ?? d.book_to_bill.ltm
    if (below >= 2) out.push({ tone: 'watch', text: `New orders have been below revenue for ${below} quarters in a row (book-to-bill ${ratio}). The order book is not being replenished.` })
    else if (ratio === 'above 1.2' || ratio === '1.05 to 1.2') out.push({ tone: 'good', text: `New orders are running ahead of revenue (book-to-bill ${ratio}).` })
    else if (ratio) out.push({ tone: 'note', text: `Book-to-bill is ${ratio} in the latest quarter.` })
  }

  if (d.backlog?.coverage) {
    const c = d.backlog.coverage
    const thin = c === 'under 1 month' || c === '1-2 months' || c === '2-3 months'
    out.push({
      tone: thin ? 'watch' : 'note',
      text: `Backlog covers ${c} of revenue${thin ? ', which leaves little cushion if orders slow' : ''}.` +
        (d.backlog.due_within_90_days ? ` ${d.backlog.due_within_90_days} of it is due within 90 days.` : ''),
    })
  }

  if (d.concentration) {
    const c = d.concentration
    const heavy = c.level === 'high' || c.top1 === '30-40%' || c.top1 === '40-50%' || c.top1 === 'over 50%'
    out.push({
      tone: heavy ? 'watch' : 'note',
      text: `Your largest customer is ${c.top1} of revenue and the top three together are ${c.top3}. Concentration is ${c.level}.`,
    })
  }

  for (const cu of d.customers?.top ?? []) {
    const label = name(cu.token, cu.rank)
    const big = !['under 2%', '2-5%'].includes(cu.share)
    if (big && isDownMore(cu.bookings_trend)) out.push({ tone: 'watch', text: `${label} (${cu.share} of revenue): bookings are ${cu.bookings_trend}.` })
    else if (big && isDownMore(cu.revenue_trend)) out.push({ tone: 'watch', text: `${label} (${cu.share} of revenue): revenue is ${cu.revenue_trend}.` })
    if (cu.flags.includes('lapsing')) out.push({ tone: 'watch', text: `${label} (${cu.share} of revenue) has slowed sharply in the last two quarters.` })
    if (cu.flags.includes('new')) out.push({ tone: 'good', text: `${label} is a new customer already at ${cu.share} of revenue.` })
    if (isUp(cu.bookings_trend) && big && cu.bookings_trend !== 'up 2-5%') out.push({ tone: 'good', text: `${label} (${cu.share} of revenue): bookings are ${cu.bookings_trend}.` })
  }

  if (d.customers?.lapsed && !['under 2%', '2-5%'].includes(d.customers.lapsed.prior_share)) {
    out.push({ tone: 'watch', text: `Customers that bought the year before but have not bought in the last two quarters made up ${d.customers.lapsed.prior_share} of that year's revenue.` })
  }

  return out
}
