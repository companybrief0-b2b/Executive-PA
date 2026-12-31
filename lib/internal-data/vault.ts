// The vault: customer (and segment, region) names, encrypted in the browser.
//
// A passphrase that only the company knows is stretched (PBKDF2-SHA-256, 600,000 rounds)
// into two keys: one encrypts the name list (AES-256-GCM), one makes the coded labels
// (HMAC-SHA-256). The server stores only the salt and the encrypted list, so a breach of the
// database, the hosting platform or its keys reveals no names, and without the passphrase the
// coded labels cannot be reversed or recomputed. Lose the passphrase and the names are gone
// (the digests still work, with coded labels): there is deliberately no recovery path.
//
// Uses WebCrypto, which exists in browsers and in Node 19 and later.

export const KDF_ITERATIONS = 600_000

const enc = new TextEncoder()
const dec = new TextDecoder()
const subtle = () => globalThis.crypto.subtle

export interface VaultKeys {
  aes: CryptoKey
  mac: CryptoKey
}

/** What the server stores. Nothing in it is readable without the passphrase. */
export interface VaultRecord {
  version: 1
  salt: string
  iterations: number
  iv: string
  ciphertext: string
}

/** Coded label -> real name. Exists only in the browser, or encrypted in the vault. */
export type NameMap = Record<string, string>

export function toB64(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

export function fromB64(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

const hex = (bytes: Uint8Array) => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')

export function newSalt(): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(16))
}

/** Why a passphrase is too weak, or null if it is fine. */
export function passphraseProblem(p: string): string | null {
  if (p.length < 12) return 'Use at least 12 characters. A few random words work well.'
  if (new Set(p).size < 6) return 'That passphrase is too repetitive.'
  return null
}

export async function deriveKeys(passphrase: string, salt: Uint8Array, iterations = KDF_ITERATIONS): Promise<VaultKeys> {
  const base = await subtle().importKey('raw', enc.encode(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveBits'])
  const bits = new Uint8Array(await subtle().deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations }, base, 512,
  ))
  const aes = await subtle().importKey('raw', bits.slice(0, 32) as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt'])
  const mac = await subtle().importKey('raw', bits.slice(32) as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return { aes, mac }
}

/** A stable coded label for a normalised name: the same name always gets the same label under the same passphrase. */
export async function tokenFor(keys: VaultKeys, prefix: 'c' | 's' | 'r', normalized: string): Promise<string> {
  const sig = new Uint8Array(await subtle().sign('HMAC', keys.mac, enc.encode(`${prefix}:${normalized}`)))
  return `${prefix}_${hex(sig).slice(0, 12)}`
}

/** Encrypt the name list. A fresh random IV is used every time. */
export async function sealVault(keys: VaultKeys, salt: Uint8Array, names: NameMap, iterations = KDF_ITERATIONS): Promise<VaultRecord> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, keys.aes, enc.encode(JSON.stringify(names))))
  return { version: 1, salt: toB64(salt), iterations, iv: toB64(iv), ciphertext: toB64(ct) }
}

/** Open a stored vault. Throws "Wrong passphrase" if the passphrase does not match. */
export async function openVault(passphrase: string, record: VaultRecord): Promise<{ keys: VaultKeys; names: NameMap; salt: Uint8Array }> {
  const salt = fromB64(record.salt)
  const keys = await deriveKeys(passphrase, salt, record.iterations)
  try {
    const plain = await subtle().decrypt({ name: 'AES-GCM', iv: fromB64(record.iv) as BufferSource }, keys.aes, fromB64(record.ciphertext) as BufferSource)
    return { keys, names: JSON.parse(dec.decode(plain)) as NameMap, salt }
  } catch {
    throw new Error('Wrong passphrase')
  }
}
