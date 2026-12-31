import Link from 'next/link'
import { supabaseAdmin as supabase } from '@/lib/supabase/server'
import { getSessionUser } from '@/lib/get-company'
import InternalDataView, { type DigestRow } from '@/components/internal-data/InternalDataView'

export const dynamic = 'force-dynamic'

export default async function InternalDataPage() {
  const session = await getSessionUser()
  if (!session?.companyId) {
    return (
      <div className="mx-auto max-w-xl p-8 text-center">
        <h1 className="text-xl font-semibold text-gray-900 dark:text-white">Set up your company first</h1>
        <Link href="/profile" className="mt-4 inline-block rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white">Open company profile</Link>
      </div>
    )
  }

  const [{ data: company }, { data: digests }, { data: vault }] = await Promise.all([
    supabase.from('companies').select('name').eq('id', session.companyId).single(),
    supabase.from('internal_digests').select('id, created_at, digest').eq('company_id', session.companyId).order('created_at', { ascending: false }).limit(12),
    supabase.from('internal_vaults').select('company_id').eq('company_id', session.companyId).maybeSingle(),
  ])

  return <InternalDataView companyName={(company?.name as string) ?? 'your company'} hasVault={!!vault} digests={(digests ?? []) as DigestRow[]} />
}
