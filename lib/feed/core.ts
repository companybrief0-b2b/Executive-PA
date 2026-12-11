// The feed's pure logic: the search prompt, checking what the search agent reported,
// and never showing the same article or event twice. No network, no database, so it
// can be tested on its own (relative imports only).

export const ENTITY_TYPES = ['company', 'competitor', 'customer', 'industry', 'supplier', 'regulation'] as const
export type EntityType = typeof ENTITY_TYPES[number]

export const FEED_ROLES = ['CEO', 'CFO', 'CMO', 'CTO', 'COO', 'Sales', 'HR'] as const
export type FeedRole = typeof FEED_ROLES[number]

/** One article as it is stored and shown. */
export interface FeedArticle {
  url: string
  url_key: string
  title: string
  publisher: string | null
  published_on: string | null
  entity: string | null
  entity_type: EntityType | null
  summary: string | null
  why_it_matters: string | null
  roles: FeedRole[]
  importance: number
  event_key: string | null
}

// ── Links ─────────────────────────────────────────────────────────────────────

const TRACKING_PARAM = /^(utm_[a-z]+|fbclid|gclid|mc_cid|mc_eid|ocid|cmpid|ref|src|guccounter)$/i

/**
 * A stable key for an article link: same host (without www), path without a trailing
 * slash, tracking parameters and the #fragment removed. Two links that open the same
 * article get the same key.
 */
export function urlKey(raw: string): string {
  try {
    const u = new URL(raw.trim())
    const params = [...u.searchParams.entries()].filter(([k]) => !TRACKING_PARAM.test(k)).sort(([a], [b]) => a.localeCompare(b))
    const query = params.length ? '?' + params.map(([k, v]) => `${k}=${v}`).join('&') : ''
    const path = u.pathname.replace(/\/+$/, '') || ''
    return `${u.hostname.replace(/^www\./, '').toLowerCase()}${path}${query}`
  } catch {
    return raw.trim().toLowerCase()
  }
}

// ── What the reader told us ───────────────────────────────────────────────────

export interface Preferences {
  more: string[]
  less: string[]
}

/** Turn reactions ("more" / "less" / "hide" on an item about an entity) into a short list each way. */
export function preferencesFrom(reactions: { reaction: string; entity: string | null }[]): Preferences {
  const score = new Map<string, number>()
  for (const r of reactions) {
    if (!r.entity) continue
    const delta = r.reaction === 'more' || r.reaction === 'save' ? 1 : r.reaction === 'less' ? -2 : r.reaction === 'hide' ? -1 : 0
    if (delta) score.set(r.entity, (score.get(r.entity) ?? 0) + delta)
  }
  const ranked = [...score.entries()].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
  return {
    more: ranked.filter(([, s]) => s > 0).slice(0, 6).map(([e]) => e),
    less: ranked.filter(([, s]) => s < 0).slice(0, 6).map(([e]) => e),
  }
}

// ── The search prompt ─────────────────────────────────────────────────────────

export interface SweepInput {
  today: string
  companyName: string
  industry?: string | null
  makes: string[]
  competitors: string[]
  customers: string[]
  inputs: string[]
  places: string[]
  recentTitles: string[]
  preferences: Preferences
  maxItems?: number
}

const list = (items: string[]) => (items.length ? items.join('; ') : '(none listed)')

export function buildSweepPrompt(input: SweepInput): string {
  const max = input.maxItems ?? 15
  const recent = input.recentTitles.slice(0, 40)
  return `Today is ${input.today}. You are the news scout for the leadership team of ${input.companyName}${input.industry ? ` (${input.industry})` : ''}.
What they make or sell: ${list(input.makes)}.
Competitors: ${list(input.competitors)}.
Key customers: ${list(input.customers)}.
Material inputs and suppliers: ${list(input.inputs)}.
Where they operate: ${list(input.places)}.

Search the web for articles published in the last 7 days that one of their executives would genuinely want to open: things that change their competitive position, a customer's demand, their technology, their costs or their regulation.

Look for:
- the company's own news;
- competitor launches, partnerships, acquisitions, results and guidance, plant openings or closures, leadership changes;
- customer programmes, orders, production ramps or cuts, capex, restructuring, leadership changes;
- new technology, standards or research in what they make;
- regulation, tariffs or export controls that name their products, customers or inputs;
- supplier or input news only when it is specific (a named supplier, a shortage, a price shock).

Leave out:
- general macroeconomics and geopolitics that do not name one of these companies, customers or products;
- stock-price, option-quote and "is this stock a buy" pages;
- "market will reach $X by 2035" research press releases;
- home pages, news indexes, job listings, daily-roundup pages and videos: report a specific article or press release;
- anything older than 7 days, and anything you could not open.
${input.preferences.more.length ? `\nThe readers asked for more about: ${input.preferences.more.join('; ')}.` : ''}${input.preferences.less.length ? `\nThe readers asked for less about: ${input.preferences.less.join('; ')}. Include those only if it is major news.` : ''}
${recent.length ? `\nAlready in their feed (do not report these stories again; report a story only if there is a genuinely new development):\n${recent.map(t => `- ${t}`).join('\n')}\n` : ''}
Run several targeted searches: by competitor, by customer, by technology, and for the company itself. Spread the searches so no single topic takes most of them.

Then call report_articles with the ${Math.min(8, max)} to ${max} best articles, most important first, in one call if you can. Use only URLs that appeared in your search results. For each article:
- summary: one factual sentence, what happened, with the number or name that matters;
- why_it_matters: one sentence on the specific consequence for ${input.companyName}; no generic statements;
- importance: 5 = must read today, 4 = important, 3 = worth knowing. Do not report anything you would rate below 3;
- event_key: a short slug for the underlying event, identical for two articles about the same event.`
}

/** Tool the agent calls once with its results. */
export const REPORT_TOOL = {
  name: 'report_articles',
  description: 'Report the articles you found, most important first. Call it at the end with everything you found; call it again only for articles you have not reported yet.',
  strict: true,
  input_schema: {
    type: 'object' as const,
    additionalProperties: false,
    required: ['articles'],
    properties: {
      articles: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['url', 'title', 'publisher', 'published', 'entity', 'entity_type', 'summary', 'why_it_matters', 'roles', 'importance', 'event_key'],
          properties: {
            url: { type: 'string' },
            title: { type: 'string' },
            publisher: { type: 'string' },
            published: { type: 'string', description: 'Publication date, YYYY-MM-DD' },
            entity: { type: 'string', description: 'The company, customer, competitor or topic this is about' },
            entity_type: { type: 'string', enum: [...ENTITY_TYPES] },
            summary: { type: 'string' },
            why_it_matters: { type: 'string' },
            roles: { type: 'array', items: { type: 'string', enum: [...FEED_ROLES] } },
            importance: { type: 'integer' },
            event_key: { type: 'string' },
          },
        },
      },
    },
  },
}

// ── Checking what came back ──────────────────────────────────────────────────

export interface Known {
  urlKeys: Set<string>
  eventKeys: Set<string>
}

export interface Checked {
  articles: FeedArticle[]
  dropped: { invalid: number; unverified: number; mismatch: number; low: number; known: number; sameEvent: number; stale: number }
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')

function eventSlug(v: unknown): string | null {
  const s = text(v, 80).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return s || null
}

const TITLE_STOP = new Set(['with', 'from', 'that', 'this', 'what', 'will', 'have', 'after', 'about', 'into', 'over', 'amid', 'news', 'says', 'says'])

function titleWords(s: string): Set<string> {
  return new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 3 && !TITLE_STOP.has(w)))
}

/** Two titles describe the same page when they share at least two meaningful words (or most of the shorter one). */
export function sameTitle(a: string, b: string): boolean {
  const wa = titleWords(a), wb = titleWords(b)
  if (wa.size === 0 || wb.size === 0) return true // nothing to compare
  let shared = 0
  for (const w of wa) if (wb.has(w)) shared++
  return shared >= 2 || shared / Math.min(wa.size, wb.size) >= 0.5
}

/** "Headline - Reuters" -> "Headline" when the suffix is the publisher. */
export function stripPublisherSuffix(title: string, publisher: string | null): string {
  if (!publisher) return title
  const m = title.match(/^(.*\S)\s+[-|–—:]\s+([^-|–—:]{2,60})$/)
  if (!m) return title
  const tail = m[2].toLowerCase().replace(/[^a-z0-9]/g, ''), pub = publisher.toLowerCase().replace(/[^a-z0-9]/g, '')
  return tail && pub && (pub.includes(tail) || tail.includes(pub)) ? m[1] : title
}

/**
 * Keep only what can be trusted and is new:
 * - the link must be one the web search actually returned (never a link the model wrote),
 *   and the title the model gave must describe that page (a wrong link is dropped);
 * - an article already in the feed is dropped, and so is a new article about an event
 *   the feed already covers;
 * - anything published more than `maxAgeDays` ago is dropped.
 */
export function checkReported(
  raw: unknown,
  searchResults: Map<string, string>,
  known: Known,
  today: Date,
  opts: { maxAgeDays?: number; maxItems?: number; minImportance?: number } = {},
): Checked {
  const maxAgeDays = opts.maxAgeDays ?? 10
  const maxItems = opts.maxItems ?? 20
  const minImportance = opts.minImportance ?? 3
  const searched = new Map([...searchResults].map(([u, t]) => [urlKey(u), t] as const))
  const dropped = { invalid: 0, unverified: 0, mismatch: 0, low: 0, known: 0, sameEvent: 0, stale: 0 }
  const out: FeedArticle[] = []
  const batchKeys = new Set<string>()

  for (const entry of Array.isArray(raw) ? raw : []) {
    if (!entry || typeof entry !== 'object') { dropped.invalid++; continue }
    const r = entry as Record<string, unknown>
    const url = text(r.url, 1000)
    const title = text(r.title, 300)
    if (!/^https?:\/\//i.test(url) || !title) { dropped.invalid++; continue }
    const key = urlKey(url)
    if (!searched.has(key)) { dropped.unverified++; continue }
    const pageTitle = searched.get(key) ?? ''
    if (pageTitle && !sameTitle(title, pageTitle)) { dropped.mismatch++; continue }
    if (known.urlKeys.has(key) || batchKeys.has(key)) { dropped.known++; continue }
    const event = eventSlug(r.event_key)
    if (event && known.eventKeys.has(event)) { dropped.sameEvent++; continue }

    let published: string | null = null
    const m = text(r.published, 40).match(/^(\d{4})-(\d{2})-(\d{2})/)
    if (m) {
      const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`)
      const ageDays = (today.getTime() - d.getTime()) / 86_400_000
      if (Number.isFinite(ageDays)) {
        if (ageDays > maxAgeDays) { dropped.stale++; continue }
        if (ageDays >= -1) published = `${m[1]}-${m[2]}-${m[3]}`
      }
    }

    const importance = Math.min(5, Math.max(1, Math.round(Number(r.importance) || 3)))
    if (importance < minImportance) { dropped.low++; continue }
    const entityType = ENTITY_TYPES.find(t => t === r.entity_type) ?? null
    const roles = (Array.isArray(r.roles) ? r.roles : []).filter((x): x is FeedRole => FEED_ROLES.includes(x as FeedRole))

    batchKeys.add(key)
    out.push({
      url, url_key: key,
      // The page's own title is the reliable one; the model's is only a fallback.
      title: stripPublisherSuffix(pageTitle ? text(pageTitle, 300) : title, text(r.publisher, 80) || null),
      publisher: text(r.publisher, 80) || null,
      published_on: published,
      entity: text(r.entity, 80) || null,
      entity_type: entityType,
      summary: text(r.summary, 500) || null,
      why_it_matters: text(r.why_it_matters, 400) || null,
      roles: [...new Set(roles)],
      importance,
      event_key: event,
    })
    if (out.length >= maxItems) break
  }
  return { articles: out, dropped }
}

// ── Article pictures ─────────────────────────────────────────────────────────

/** The preview image a page declares (og:image or twitter:image), as an absolute https URL. */
export function extractPreviewImage(html: string, pageUrl: string): string | null {
  const head = html.slice(0, 200_000)
  const patterns = [
    /<meta[^>]+(?:property|name)=["']og:image(?::secure_url)?["'][^>]*content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']og:image(?::secure_url)?["']/i,
    /<meta[^>]+(?:property|name)=["']twitter:image(?::src)?["'][^>]*content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']twitter:image(?::src)?["']/i,
  ]
  for (const re of patterns) {
    const m = head.match(re)
    if (!m) continue
    try {
      const abs = new URL(m[1].replace(/&amp;/g, '&').trim(), pageUrl)
      if (abs.protocol === 'https:') return abs.toString()
    } catch { /* not a usable URL */ }
  }
  return null
}

// ── Showing it ───────────────────────────────────────────────────────────────

export interface FeedCardItem {
  id: string
  event_key: string | null
  importance: number
  found_at: string
}

/**
 * Group items that cover the same event into one card (the most important article leads,
 * the others are "more coverage"). Order is kept from the input.
 */
export function groupByEvent<T extends FeedCardItem>(items: T[]): { lead: T; more: T[] }[] {
  const groups: { lead: T; more: T[] }[] = []
  const byEvent = new Map<string, { lead: T; more: T[] }>()
  for (const item of items) {
    const g = item.event_key ? byEvent.get(item.event_key) : undefined
    if (!g) {
      const fresh = { lead: item, more: [] as T[] }
      groups.push(fresh)
      if (item.event_key) byEvent.set(item.event_key, fresh)
    } else if (item.importance > g.lead.importance) {
      g.more.unshift(g.lead)
      g.lead = item
    } else {
      g.more.push(item)
    }
  }
  return groups
}
