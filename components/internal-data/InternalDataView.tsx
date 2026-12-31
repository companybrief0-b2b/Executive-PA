'use client'

import { useRouter } from 'next/navigation'
import UploadWizard from './UploadWizard'
import DigestPanel from './DigestPanel'
import type { Digest } from '@/lib/internal-data/types'

export interface DigestRow {
  id: string
  created_at: string
  digest: Digest
}

export default function InternalDataView({
  companyName, hasVault, digests,
}: {
  companyName: string
  hasVault: boolean
  digests: DigestRow[]
}) {
  const router = useRouter()
  const latest = digests[0]

  async function remove(id: string) {
    if (!window.confirm('Delete this digest? This cannot be undone.')) return
    await fetch(`/api/internal-data/digests?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
    router.refresh()
  }

  return (
    <div className="mx-auto max-w-5xl space-y-8 px-4 py-6 sm:px-6 sm:py-8">
      <header>
        <h1 className="text-3xl font-bold tracking-tight text-gray-900 dark:text-white">Internal data</h1>
        <p className="mt-1 max-w-3xl text-sm text-gray-500 dark:text-gray-400">
          Add {companyName}&rsquo;s revenue, bookings and backlog and see them next to what is happening outside, without the numbers ever leaving your hands.
        </p>
        <ul className="mt-4 grid gap-3 text-sm text-gray-600 dark:text-gray-300 sm:grid-cols-3">
          <li className="rounded-xl border border-gray-200 bg-white p-4 dark:border-white/10 dark:bg-gray-800"><strong className="block text-gray-900 dark:text-white">Read in your browser</strong>Files are never uploaded. The calculations run on your computer.</li>
          <li className="rounded-xl border border-gray-200 bg-white p-4 dark:border-white/10 dark:bg-gray-800"><strong className="block text-gray-900 dark:text-white">Only bands leave</strong>No amounts, no names, no employees. Shares and trends are rounded into ranges like &ldquo;10-15%&rdquo;. The server checks this again.</li>
          <li className="rounded-xl border border-gray-200 bg-white p-4 dark:border-white/10 dark:bg-gray-800"><strong className="block text-gray-900 dark:text-white">Names are encrypted</strong>Customer names are locked with a passphrase only you hold. A database breach reveals none.</li>
        </ul>
      </header>

      <UploadWizard hasVault={hasVault} onUploaded={() => router.refresh()} />

      {latest ? (
        <DigestPanel id={latest.id} digest={latest.digest} createdAt={latest.created_at} onDelete={remove} />
      ) : (
        <p className="rounded-2xl border border-dashed border-gray-300 p-8 text-center text-sm text-gray-500 dark:border-white/10 dark:text-gray-400">
          No digest yet. Add a file above to see your revenue, bookings and backlog in bands.
        </p>
      )}
    </div>
  )
}
