import { NextResponse } from 'next/server'
import { supabaseAdmin as supabase } from '@/lib/supabase/server'
import { getSessionUser } from '@/lib/get-company'

const REACTIONS = ['save', 'hide', 'more', 'less', 'open'] as const
type Reaction = typeof REACTIONS[number]

// POST { itemId, reaction, on }: record (on=true) or undo (on=false) a reader's reaction.
// "more" and "less" cancel each other.
export async function POST(request: Request) {
  const session = await getSessionUser()
  if (!session?.userId || !session.companyId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await request.json().catch(() => ({})) as { itemId?: string; reaction?: string; on?: boolean }
  const reaction = REACTIONS.find(r => r === body.reaction) as Reaction | undefined
  if (!body.itemId || !reaction) return NextResponse.json({ error: 'Invalid payload' }, { status: 400 })

  const { data: item } = await supabase
    .from('feed_items')
    .select('id')
    .eq('id', body.itemId)
    .eq('company_id', session.companyId)
    .maybeSingle()
  if (!item) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const base = { item_id: body.itemId, user_id: session.userId }
  if (body.on === false) {
    await supabase.from('feed_reactions').delete().match({ ...base, reaction })
    return NextResponse.json({ ok: true })
  }

  if (reaction === 'more' || reaction === 'less') {
    await supabase.from('feed_reactions').delete().match({ ...base, reaction: reaction === 'more' ? 'less' : 'more' })
  }
  const { error } = await supabase
    .from('feed_reactions')
    .upsert({ ...base, company_id: session.companyId, reaction }, { onConflict: 'item_id,user_id,reaction', ignoreDuplicates: true })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
