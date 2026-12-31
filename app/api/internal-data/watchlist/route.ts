import { NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/get-company'
import { watchListFor } from '@/lib/internal-data/server'

// The names in the company's own profile, so the browser can mark matching customers.
export async function GET() {
  const session = await getSessionUser()
  if (!session?.companyId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return NextResponse.json({ names: await watchListFor(session.companyId) })
}
