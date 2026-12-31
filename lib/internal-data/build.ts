// The browser-side pipeline for one upload: open (or create) the vault, make the coded
// labels, compute the digest, pass it through the firewall, and re-seal the vault with the
// new names. Everything here runs on the reader's own machine. The two things it returns
// are exactly what gets sent to the server: the digest (bands and coded labels) and the
// encrypted vault (ciphertext).

import { computeDigest, namesIn } from './metrics'
import { assertSafeDigest } from './firewall'
import { normalizeName } from './parse'
import {
  deriveKeys, newSalt, openVault, sealVault, tokenFor, KDF_ITERATIONS,
  type NameMap, type VaultKeys, type VaultRecord,
} from './vault'
import type { DatasetRows, Digest } from './types'

export interface BuildInput {
  data: DatasetRows
  passphrase: string
  /** The vault already stored for this company, or null the first time. */
  vault: VaultRecord | null
  /** Names the company keeps in its profile. A customer that matches one is tagged with it. */
  watchList: string[]
  /** Tag customers that match the watch list. Off means no customer is named in the digest at all. */
  tagWatchList: boolean
  asOf: Date
  /** Only tests lower this. */
  iterations?: number
}

export interface BuildResult {
  digest: Digest
  vault: VaultRecord
  stats: {
    customers: number
    segments: number
    regions: number
    newNames: number
    watchMatches: string[]
  }
}

/** A watch-list name matches when it appears in the customer's name (or the other way round), ignoring "Ltd" and the like. */
export function matchWatch(customerName: string, watchList: string[]): string | null {
  const n = normalizeName(customerName)
  if (n.length < 3) return null
  for (const w of watchList) {
    const k = normalizeName(w)
    if (k.length >= 3 && (n === k || n.includes(k) || (k.includes(n) && n.length >= 5))) return w
  }
  return null
}

export async function buildUpload(input: BuildInput): Promise<BuildResult> {
  const iterations = input.vault?.iterations ?? input.iterations ?? KDF_ITERATIONS
  let keys: VaultKeys, salt: Uint8Array, known: NameMap
  if (input.vault) {
    const opened = await openVault(input.passphrase, input.vault)   // throws "Wrong passphrase"
    keys = opened.keys; salt = opened.salt; known = opened.names
  } else {
    salt = newSalt()
    keys = await deriveKeys(input.passphrase, salt, iterations)
    known = {}
  }

  const { customers, segments, regions } = namesIn(input.data)
  const customerTokens = new Map<string, string>(), segmentTokens = new Map<string, string>(), regionTokens = new Map<string, string>()
  const names: NameMap = { ...known }
  let newNames = 0
  const remember = async (prefix: 'c' | 's' | 'r', source: Map<string, string>, target: Map<string, string>) => {
    for (const [key, display] of source) {
      const token = await tokenFor(keys, prefix, key)
      target.set(key, token)
      if (!(token in names)) { names[token] = display; newNames++ }
    }
  }
  await remember('c', customers, customerTokens)
  await remember('s', segments, segmentTokens)
  await remember('r', regions, regionTokens)

  const watchMatches = new Set<string>()
  const digest = computeDigest(input.data, {
    asOf: input.asOf,
    customerToken: k => customerTokens.get(k) as string,
    groupToken: (kind, k) => (kind === 'segment' ? segmentTokens : regionTokens).get(k) as string,
    watch: input.tagWatchList
      ? name => { const m = matchWatch(name, input.watchList); if (m) watchMatches.add(m); return m }
      : undefined,
  })

  // Last line of defence before anything is sent: only allowed shapes pass.
  assertSafeDigest(digest, { watchList: input.watchList })

  const vault = await sealVault(keys, salt, names, iterations)
  return {
    digest,
    vault,
    stats: { customers: customers.size, segments: segments.size, regions: regions.size, newNames, watchMatches: [...watchMatches] },
  }
}
