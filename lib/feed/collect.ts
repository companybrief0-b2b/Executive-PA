// Collects new feed articles for one company: a Claude web-search sweep finds them,
// lib/feed/core.ts checks them (real links only, nothing already shown), the article's
// preview image is read from its page, and the new items are saved.

import Anthropic from '@anthropic-ai/sdk'
import { anthropic } from '@/lib/claude/client'
import { supabaseAdmin as supabase } from '@/lib/supabase/server'
import {
  buildSweepPrompt, checkReported, extractPreviewImage, preferencesFrom, REPORT_TOOL,
  type FeedArticle,
} from './core'

/**
 * Model for the sweep. Claude Haiku 5.5 found more articles than Opus 5.5 on the first VPG
 * comparison at roughly a quarter of the cost; set FEED_MODEL=claude-opus-5-5 to switch back.
 */
export const FEED_MODEL = process.env.FEED_MODEL?.trim() || 'claude-haiku-5-5'
/** Web searches per sweep. Each costs $0.01 plus the tokens of what it returns. */
const MAX_SEARCHES = Math.min(20, Math.max(3, Number(process.env.FEED_MAX_SEARCHES) || 10))
/** A refresh asked for by a reader is refused if the last one finished this recently. */
export const USER_REFRESH_GAP_MS = 6 * 60 * 60 * 1000
const RECENT_DAYS = 21

/** Cost of one request, USD. Prices are per million tokens (input, output); Haiku 5.5 costs more past 100K input tokens. */
function requestCost(model: string, inputTokens: number, outputTokens: number): number {
  const [inPrice, outPrice] =
    model.includes('haiku') ? (inputTokens > 100_000 ? [0.5, 2.5] : [0.1, 0.5])
    : model.includes('sonnet') ? [2, 10]
    : [4, 20]
  return (inputTokens * inPrice + outputTokens * outPrice) / 1e6
}

export interface CollectResult {
  runId: string
  added: number
  reported: number
  skipped: number
  searches: number
  costUsd: number
  seconds: number
}

function listNames(rows: unknown): string[] {
  return (Array.isArray(rows) ? rows : [])
    .map(r => (typeof r === 'string' ? r : (r as { name?: string; country?: string })?.name ?? (r as { country?: string })?.country ?? ''))
    .map(s => String(s).trim())
    .filter(Boolean)
}

/** Reads a page just far enough to find its preview image. Never throws. */
async function previewImage(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(6000),
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; CompanyBriefBot/1.0; +https://www.companybrief.net)', Accept: 'text/html' },
    })
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('html')) return null
    const html = (await res.text()).slice(0, 300_000)
    return extractPreviewImage(html, res.url || url)
  } catch {
    return null
  }
}

async function withImages(articles: FeedArticle[]): Promise<(FeedArticle & { image_url: string | null })[]> {
  const out: (FeedArticle & { image_url: string | null })[] = []
  for (let i = 0; i < articles.length; i += 5) {
    const batch = articles.slice(i, i + 5)
    const images = await Promise.all(batch.map(a => previewImage(a.url)))
    batch.forEach((a, j) => out.push({ ...a, image_url: images[j] }))
  }
  return out
}

interface SweepOutcome {
  reported: unknown
  /** Every page the searches returned: url -> the page's own title. */
  searchResults: Map<string, string>
  searches: number
  inputTokens: number
  outputTokens: number
  costUsd: number
}

const MAX_REPORTED = 20

/**
 * One web-search sweep. Handles paused turns, and accepts the results in several
 * report_articles calls (the agent sometimes reports as it goes). Returns every URL
 * the searches returned, so reported links can be checked against them.
 */
async function sweep(prompt: string): Promise<SweepOutcome> {
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: prompt }]
  const searchResults = new Map<string, string>()
  const reported: unknown[] = []
  let searches = 0, inputTokens = 0, outputTokens = 0, tokenCost = 0

  for (let round = 0; round < 6; round++) {
    const params = {
      model: FEED_MODEL,
      max_tokens: 16000,
      // If the model declines, the API retries on a fallback model it picks.
      // (Haiku 5.5 has no server-side fallback.)
      ...(FEED_MODEL.includes('haiku') ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }),
      output_config: { effort: 'medium' as const },
      tools: [
        // The search budget is for the whole sweep, not each round.
        { type: 'web_search_20260209' as const, name: 'web_search' as const, max_uses: Math.max(1, MAX_SEARCHES - searches) },
        REPORT_TOOL,
      ],
      messages,
    }
    const response = await anthropic.beta.messages.create(
      params as unknown as Anthropic.Beta.MessageCreateParamsNonStreaming,
    )

    const roundInput = (response.usage.input_tokens ?? 0) + (response.usage.cache_read_input_tokens ?? 0)
    inputTokens += roundInput
    outputTokens += response.usage.output_tokens ?? 0
    tokenCost += requestCost(FEED_MODEL, roundInput, response.usage.output_tokens ?? 0)
    searches += response.usage.server_tool_use?.web_search_requests ?? 0

    for (const block of response.content) {
      if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
        for (const r of block.content) if (r.type === 'web_search_result' && r.url) searchResults.set(r.url, r.title ?? '')
      }
    }

    if (response.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: response.content })
      continue
    }
    if (response.stop_reason === 'refusal') throw new Error('The search model declined this request')

    const calls = response.content.filter(
      (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use' && b.name === REPORT_TOOL.name,
    )
    if (calls.length === 0) {
      // The agent is done. If it never reported anything, keep what it said for diagnosis.
      if (reported.length === 0) {
        const said = response.content.filter(b => b.type === 'text').map(b => (b as { text: string }).text).join(' ').slice(0, 600)
        console.warn('[feed] sweep ended without reporting articles', { stop: response.stop_reason, round, searches, said })
      }
      break
    }
    for (const c of calls) {
      const articles = (c.input as { articles?: unknown }).articles
      if (Array.isArray(articles)) reported.push(...articles)
    }
    if (reported.length >= MAX_REPORTED) break

    messages.push({ role: 'assistant', content: response.content })
    messages.push({
      role: 'user',
      content: calls.map(c => ({
        type: 'tool_result' as const,
        tool_use_id: c.id,
        content: `Saved. ${reported.length} article${reported.length === 1 ? '' : 's'} so far. If you have more that meet the bar, search further if you need to and call report_articles again with only the new ones. If not, reply DONE.`,
      })),
    })
  }
  return { reported, searchResults, searches, inputTokens, outputTokens, costUsd: tokenCost + searches * 0.01 }
}

export async function collectFeed(companyId: string, trigger: 'schedule' | 'user'): Promise<CollectResult> {
  const t0 = Date.now()
  const today = new Date()

  const { data: company, error: companyErr } = await supabase
    .from('companies')
    .select('id, name, industry, company_profiles(*)')
    .eq('id', companyId)
    .single()
  if (companyErr || !company) throw new Error('Company not found')
  const profile = (company.company_profiles as Record<string, unknown>[] | null)?.[0] ?? {}

  const since = new Date(today.getTime() - RECENT_DAYS * 86_400_000).toISOString()
  const [{ data: recent }, { data: reactions }, { data: locations }] = await Promise.all([
    supabase.from('feed_items').select('url_key, event_key, title').eq('company_id', companyId).gte('found_at', since).order('found_at', { ascending: false }).limit(200),
    supabase.from('feed_reactions').select('reaction, feed_items(entity)').eq('company_id', companyId).gte('created_at', new Date(today.getTime() - 60 * 86_400_000).toISOString()).limit(500),
    supabase.from('company_locations').select('country_name, city').eq('company_id', companyId),
  ])

  const prefs = preferencesFrom((reactions ?? []).map(r => ({
    reaction: r.reaction as string,
    entity: ((r.feed_items as { entity?: string | null } | null)?.entity) ?? null,
  })))

  const products = typeof profile.products === 'string' && profile.products.trim() ? [profile.products.trim().slice(0, 300)] : []
  const prompt = buildSweepPrompt({
    today: today.toISOString().slice(0, 10),
    companyName: company.name as string,
    industry: (company.industry as string | null) ?? null,
    makes: [...listNames(profile.keywords), ...products],
    competitors: listNames(profile.competitors),
    customers: listNames(profile.customers),
    inputs: [...listNames(profile.commodities), ...listNames(profile.supplier_countries).map(c => `suppliers in ${c}`)],
    places: [...new Set((locations ?? []).map(l => [l.city, l.country_name].filter(Boolean).join(', ')))],
    recentTitles: (recent ?? []).map(r => r.title as string),
    preferences: prefs,
  })

  const { data: run } = await supabase
    .from('feed_runs')
    .insert({ company_id: companyId, trigger, model: FEED_MODEL })
    .select('id')
    .single()
  const runId = (run?.id as string) ?? ''

  try {
    const result = await sweep(prompt)
    const known = {
      urlKeys: new Set((recent ?? []).map(r => r.url_key as string)),
      eventKeys: new Set((recent ?? []).map(r => r.event_key as string | null).filter((k): k is string => !!k)),
    }
    // Links already in the feed are checked against everything stored, not just recent items.
    const { articles, dropped } = checkReported(result.reported, result.searchResults, known, today)
    let fresh = articles
    if (fresh.length) {
      const { data: older } = await supabase.from('feed_items').select('url_key').eq('company_id', companyId).in('url_key', fresh.map(a => a.url_key))
      const olderKeys = new Set((older ?? []).map(o => o.url_key as string))
      fresh = fresh.filter(a => !olderKeys.has(a.url_key))
    }

    const rows = (await withImages(fresh)).map(a => ({ ...a, company_id: companyId, run_id: runId || null, source: 'web_search' }))
    if (rows.length) {
      const { error: insertErr } = await supabase.from('feed_items').upsert(rows, { onConflict: 'company_id,url_key', ignoreDuplicates: true })
      if (insertErr) throw new Error(`Could not save feed items: ${insertErr.message}`)
    }

    const costUsd = Math.round(result.costUsd * 10000) / 10000
    const reported = Array.isArray(result.reported) ? result.reported.length : 0
    const skipped = reported - rows.length

    if (runId) {
      await supabase.from('feed_runs').update({
        status: 'complete', finished_at: new Date().toISOString(),
        searches: result.searches, input_tokens: result.inputTokens, output_tokens: result.outputTokens,
        cost_usd: costUsd, reported, added: rows.length, skipped,
      }).eq('id', runId)
    }
    console.log('[feed] collected', { company: company.name, trigger, added: rows.length, reported, dropped, searches: result.searches, costUsd })
    return { runId, added: rows.length, reported, skipped, searches: result.searches, costUsd, seconds: Math.round((Date.now() - t0) / 1000) }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (runId) await supabase.from('feed_runs').update({ status: 'failed', finished_at: new Date().toISOString(), error: message.slice(0, 500) }).eq('id', runId)
    throw err
  }
}
