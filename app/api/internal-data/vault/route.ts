import { NextResponse } from 'next/server'
import { supabaseAdmin as supabase } from '@/lib/supabase/server'
import { getSessionUser } from '@/lib/get-company'
import { readJson } from '@/lib/internal-data/server'

// The encrypted list of customer names. The server stores ciphertext only: the passphrase
// that opens it never leaves the browser.

const B64 = /^[A-Za-z0-9+/]+={0,2}$/

export async function GET() {
  const session = await getSessionUser()
  if (!session?.companyId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data } = await supabase
    .from('internal_vaults')
    .select('salt, iterations, iv, ciphertext')
    .eq('company_id', session.companyId)
    .maybeSingle()
  return NextResponse.json({ vault: data ? { version: 1, ...data } : null })
}

export async function PUT(request: Request) {
  const session = await getSessionUser()
  if (!session?.companyId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = (await readJson(request, 2_000_000)) as Record<string, unknown> | null
  const str = (v: unknown, max: number) => (typeof v === 'string' && v.length > 0 && v.length <= max && B64.test(v) ? v : null)
  const salt = str(body?.salt, 64), iv = str(body?.iv, 32), ciphertext = str(body?.ciphertext, 1_500_000)
  const iterations = body?.iterations
  if (!salt || !iv || !ciphertext || body?.version !== 1 || typeof iterations !== 'number' || !Number.isInteger(iterations) || iterations < 300_000 || iterations > 5_000_000) {
    return NextResponse.json({ error: 'Invalid vault' }, { status: 400 })
  }

  const { error } = await supabase
    .from('internal_vaults')
    .upsert({ company_id: session.companyId, salt, iterations, iv, ciphertext, updated_at: new Date().toISOString() }, { onConflict: 'company_id' })
  if (error) return NextResponse.json({ error: 'Could not save the vault' }, { status: 500 })
  return NextResponse.json({ ok: true })
}
