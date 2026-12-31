// Server-side helpers for internal data. The server never sees raw data: it receives a
// digest (band labels and coded labels) and an encrypted vault, and checks both.

import { supabaseAdmin as supabase } from '@/lib/supabase/server'

/** Names the company already keeps in its profile (key customers, competitors). */
export async function watchListFor(companyId: string): Promise<string[]> {
  const { data } = await supabase.from('company_profiles').select('customers, competitors').eq('company_id', companyId).maybeSingle()
  const names = [...((data?.customers as { name?: string }[] | null) ?? []), ...((data?.competitors as { name?: string }[] | null) ?? [])]
    .map(x => (x?.name ?? '').trim())
    .filter(Boolean)
  return [...new Set(names)]
}

/** Read a JSON body of at most `maxBytes`. Returns null if it is too large or not JSON. */
export async function readJson(request: Request, maxBytes: number): Promise<unknown | null> {
  const text = await request.text()
  if (text.length > maxBytes) return null
  try { return JSON.parse(text) } catch { return null }
}
