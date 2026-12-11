import { NextResponse } from 'next/server'
import { supabaseAdmin as supabase } from '@/lib/supabase/server'
import { getSessionUser, getIsAdmin } from '@/lib/get-company'
import { collectFeed, USER_REFRESH_GAP_MS } from '@/lib/feed/collect'

// Collects new feed articles for one company.
//   - The daily cron calls it with the cron secret and { companyId }.
//   - The "Refresh" button calls it with the reader's session (their own company only),
//     at most once every few hours, because every sweep costs money.
export const maxDuration = 300

const RUNNING_FOR_MS = 8 * 60 * 1000

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({})) as { companyId?: string }
  const cronSecret = process.env.CRON_SECRET
  const viaCron = !!cronSecret && request.headers.get('authorization') === `Bearer ${cronSecret}`

  let companyId: string | null = null
  let trigger: 'schedule' | 'user' = 'user'
  if (viaCron) {
    if (!body.companyId) return NextResponse.json({ error: 'companyId required' }, { status: 400 })
    companyId = body.companyId
    trigger = 'schedule'
  } else {
    const session = await getSessionUser()
    if (!session?.userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!session.companyId) return NextResponse.json({ error: 'Set up your company profile first' }, { status: 404 })
    companyId = session.companyId
  }

  const { data: last } = await supabase
    .from('feed_runs')
    .select('status, started_at, finished_at')
    .eq('company_id', companyId)
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (last?.status === 'running' && Date.now() - new Date(last.started_at).getTime() < RUNNING_FOR_MS) {
    return NextResponse.json({ status: 'running', message: 'Your feed is already being refreshed.' }, { status: 202 })
  }
  if (trigger === 'user' && last?.status === 'complete' && last.finished_at) {
    const waitMs = USER_REFRESH_GAP_MS - (Date.now() - new Date(last.finished_at).getTime())
    if (waitMs > 0 && !(await getIsAdmin())) {
      const hours = Math.ceil(waitMs / 3_600_000)
      return NextResponse.json(
        { status: 'too_soon', message: `Your feed was refreshed recently. You can refresh again in about ${hours} hour${hours === 1 ? '' : 's'}.` },
        { status: 429 },
      )
    }
  }

  try {
    const result = await collectFeed(companyId, trigger)
    return NextResponse.json({ status: 'complete', ...result })
  } catch (err) {
    console.error('[feed/collect] failed:', err)
    return NextResponse.json(
      { status: 'failed', error: 'Could not refresh the feed. Please try again later.', detail: err instanceof Error ? err.message.slice(0, 300) : undefined },
      { status: 500 },
    )
  }
}
