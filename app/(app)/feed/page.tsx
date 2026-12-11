import Link from 'next/link'
import { supabaseAdmin as supabase } from '@/lib/supabase/server'
import { getSessionUser } from '@/lib/get-company'
import FeedView, { type FeedItemView, type LastRun } from '@/components/feed/FeedView'

export const dynamic = 'force-dynamic'

const WINDOW_DAYS = 30

export default async function FeedPage() {
  const session = await getSessionUser()
  if (!session?.companyId) {
    return (
      <div className="mx-auto max-w-xl p-8 text-center">
        <h1 className="text-xl font-semibold text-gray-900 dark:text-white">Set up your company first</h1>
        <p className="mt-2 text-sm text-gray-500">Your feed is built from your competitors, customers and products.</p>
        <Link href="/profile" className="mt-4 inline-block rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white">Open company profile</Link>
      </div>
    )
  }

  const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000).toISOString()
  const [{ data: company }, { data: items }, { data: lastRun }] = await Promise.all([
    supabase.from('companies').select('name').eq('id', session.companyId).single(),
    supabase
      .from('feed_items')
      .select('id, url, title, publisher, published_on, image_url, entity, entity_type, summary, why_it_matters, roles, importance, event_key, found_at')
      .eq('company_id', session.companyId)
      .gte('found_at', since)
      .order('found_at', { ascending: false })
      .limit(200),
    supabase
      .from('feed_runs')
      .select('status, started_at, finished_at, added')
      .eq('company_id', session.companyId)
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ])

  const ids = (items ?? []).map(i => i.id as string)
  const { data: reactions } = ids.length
    ? await supabase.from('feed_reactions').select('item_id, reaction').eq('user_id', session.userId).in('item_id', ids)
    : { data: [] as { item_id: string; reaction: string }[] }

  const mine: Record<string, string[]> = {}
  for (const r of reactions ?? []) (mine[r.item_id as string] ??= []).push(r.reaction as string)

  return (
    <FeedView
      companyName={(company?.name as string) ?? 'your company'}
      items={(items ?? []) as FeedItemView[]}
      reactions={mine}
      lastRun={(lastRun as LastRun | null) ?? null}
      nowIso={new Date().toISOString()}
    />
  )
}
