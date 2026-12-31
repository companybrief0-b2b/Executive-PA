import { NextResponse } from 'next/server'
import { supabaseAdmin as supabase } from '@/lib/supabase/server'
import { getSessionUser } from '@/lib/get-company'
import { readJson, watchListFor } from '@/lib/internal-data/server'
import { validateDigest } from '@/lib/internal-data/firewall'

// Digests: band labels and coded labels, nothing else. The firewall runs here again, so a
// client that skipped its own check still cannot store an amount, a name or a free-text note.

export async function GET() {
  const session = await getSessionUser()
  if (!session?.companyId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data } = await supabase
    .from('internal_digests')
    .select('id, source, digest, created_at')
    .eq('company_id', session.companyId)
    .order('created_at', { ascending: false })
    .limit(12)
  return NextResponse.json({ digests: data ?? [] })
}

export async function POST(request: Request) {
  const session = await getSessionUser()
  if (!session?.userId || !session.companyId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = (await readJson(request, 100_000)) as { digest?: unknown } | null
  if (!body || body.digest === undefined) return NextResponse.json({ error: 'Invalid payload' }, { status: 400 })

  const result = validateDigest(body.digest, { watchList: await watchListFor(session.companyId) })
  if (!result.ok) {
    // The problems name fields, never the rejected values.
    return NextResponse.json({ error: 'Rejected by the privacy firewall', problems: result.errors.slice(0, 10) }, { status: 422 })
  }

  const { data, error } = await supabase
    .from('internal_digests')
    .insert({ company_id: session.companyId, source: 'upload', digest: body.digest, created_by: session.userId })
    .select('id')
    .single()
  if (error) return NextResponse.json({ error: 'Could not save the digest' }, { status: 500 })
  return NextResponse.json({ id: data.id })
}

export async function DELETE(request: Request) {
  const session = await getSessionUser()
  if (!session?.companyId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const id = new URL(request.url).searchParams.get('id')
  if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 })
  await supabase.from('internal_digests').delete().eq('id', id).eq('company_id', session.companyId)
  return NextResponse.json({ ok: true })
}
