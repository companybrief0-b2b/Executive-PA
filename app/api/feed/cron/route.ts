import { NextResponse, after } from 'next/server'
import { supabaseAdmin as supabase } from '@/lib/supabase/server'
import { appBaseUrl, postWithSecret } from '@/lib/dispatch'

// Daily feed collection (vercel.json). Each company is collected in its own
// /api/feed/collect call so each gets its own time limit.
//
// Sweeps cost money (web searches plus model tokens), so this does nothing unless
// FEED_AUTO=on is set. Companies with an enabled brief schedule are the active ones.
export const maxDuration = 300

export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET
  if (!cronSecret || request.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  }
  if (process.env.FEED_AUTO !== 'on') {
    return NextResponse.json({ skipped: 'Automatic feed collection is off (set FEED_AUTO=on to turn it on).' })
  }

  const onlyCompany = new URL(request.url).searchParams.get('company')
  let query = supabase.from('brief_schedules').select('company_id').eq('enabled', true)
  if (onlyCompany) query = query.eq('company_id', onlyCompany)
  const { data, error } = await query
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const companyIds = [...new Set((data ?? []).map(r => r.company_id as string))]
  const collectUrl = `${appBaseUrl(request)}/api/feed/collect`

  after(async () => {
    const outcomes = await Promise.allSettled(companyIds.map(async companyId => {
      const res = await postWithSecret(collectUrl, { companyId }, cronSecret)
      return { companyId, status: res.status, body: (await res.text().catch(() => '')).slice(0, 200) }
    }))
    console.log('[feed/cron] outcomes:', JSON.stringify(outcomes.map(o => (o.status === 'fulfilled' ? o.value : { error: String(o.reason) }))))
  })

  return NextResponse.json({ dispatched: companyIds.length })
}
