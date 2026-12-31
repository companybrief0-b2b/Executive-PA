// The privacy firewall. A digest is accepted only if EVERY field and value is one of the
// allowed shapes below: a band label, a small count, a date, a quarter, a coded label, or a
// name from the company's own watch list. Anything else (an unknown field, a number that is
// not a small count, a free-text string, a name) is rejected, and the digest is not sent,
// stored or shown to a model.
//
// This is deny-by-default on purpose: it does not look for "bad" content, it only lets
// known-good shapes through, so a new kind of leak cannot pass by being unanticipated.
// It runs in the browser before upload and again on the server before storage.

import {
  GROWTH_BANDS, SHARE_BANDS, RATIO_BANDS, COVERAGE_BANDS, COUNT_BANDS, CONCENTRATION_LEVELS, CUSTOMER_FLAGS,
} from './bands'

type Rule =
  | { kind: 'enum'; values: readonly string[] }
  | { kind: 'int'; min: number; max: number }
  | { kind: 'date' }
  | { kind: 'quarter' }
  | { kind: 'token'; prefix: 'c' | 's' | 'r' }
  | { kind: 'watch' }
  | { kind: 'bool' }
  | { kind: 'object'; fields: Record<string, Rule>; required?: string[] }
  | { kind: 'array'; item: Rule; max: number }

const e = (values: readonly string[]): Rule => ({ kind: 'enum', values })
const growth = e(GROWTH_BANDS), share = e(SHARE_BANDS)
const trendBlock: Rule = { kind: 'object', fields: { qoq: growth, yoy: growth, ltm_growth: growth } }
const groupFact = (prefix: 's' | 'r'): Rule => ({
  kind: 'object', required: ['token', 'share'],
  fields: { token: { kind: 'token', prefix }, share, trend: growth },
})

const DIGEST: Rule = {
  kind: 'object',
  required: ['version', 'as_of', 'window'],
  fields: {
    version: { kind: 'int', min: 1, max: 1 },
    as_of: { kind: 'date' },
    window: {
      kind: 'object', required: ['latest_quarter', 'quarters_available'],
      fields: { latest_quarter: { kind: 'quarter' }, quarters_available: { kind: 'int', min: 0, max: 40 } },
    },
    revenue: trendBlock,
    bookings: trendBlock,
    book_to_bill: {
      kind: 'object',
      fields: { last_quarter: e(RATIO_BANDS), ltm: e(RATIO_BANDS), quarters_below_1: { kind: 'int', min: 0, max: 4 } },
    },
    backlog: { kind: 'object', fields: { coverage: e(COVERAGE_BANDS), due_within_90_days: share } },
    concentration: {
      kind: 'object', required: ['top1', 'top3', 'top5', 'level', 'customers'],
      fields: { top1: share, top3: share, top5: share, level: e(CONCENTRATION_LEVELS), customers: e(COUNT_BANDS) },
    },
    customers: {
      kind: 'object', required: ['suppressed', 'top'],
      fields: {
        suppressed: { kind: 'bool' },
        top: {
          kind: 'array', max: 20,
          item: {
            kind: 'object', required: ['token', 'rank', 'share', 'flags'],
            fields: {
              token: { kind: 'token', prefix: 'c' },
              rank: { kind: 'int', min: 1, max: 1000 },
              share,
              revenue_trend: growth,
              bookings_trend: growth,
              backlog_share: share,
              watch: { kind: 'watch' },
              flags: { kind: 'array', max: 2, item: e(CUSTOMER_FLAGS) },
            },
          },
        },
        lapsed: { kind: 'object', required: ['count', 'prior_share'], fields: { count: e(COUNT_BANDS), prior_share: share } },
      },
    },
    mix: {
      kind: 'object',
      fields: { segments: { kind: 'array', max: 3, item: groupFact('s') }, regions: { kind: 'array', max: 3, item: groupFact('r') } },
    },
  },
}

export interface FirewallOptions {
  /** Names the company already keeps in its profile (key customers, competitors). A "watch" value must be one of them. */
  watchList: string[]
}

export interface FirewallResult {
  ok: boolean
  /** Paths and reasons. Never contains the rejected value itself. */
  errors: string[]
}

const TOKEN = (p: string) => new RegExp(`^${p}_[0-9a-f]{12}$`)

function check(rule: Rule, value: unknown, path: string, opts: FirewallOptions, errors: string[]) {
  const fail = (why: string) => errors.push(`${path || '(digest)'}: ${why}`)
  switch (rule.kind) {
    case 'enum':
      if (typeof value !== 'string' || !rule.values.includes(value)) fail('not an allowed label')
      return
    case 'int':
      if (typeof value !== 'number' || !Number.isInteger(value) || value < rule.min || value > rule.max) fail('not an allowed small count')
      return
    case 'bool':
      if (typeof value !== 'boolean') fail('not a yes/no value')
      return
    case 'date':
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) fail('not a date')
      return
    case 'quarter':
      if (typeof value !== 'string' || !/^\d{4}-Q[1-4]$/.test(value)) fail('not a quarter label')
      return
    case 'token':
      if (typeof value !== 'string' || !TOKEN(rule.prefix).test(value)) fail('not a coded label')
      return
    case 'watch':
      if (typeof value !== 'string' || !opts.watchList.includes(value)) fail('not a name from the watch list')
      return
    case 'array':
      if (!Array.isArray(value)) { fail('not a list'); return }
      if (value.length > rule.max) fail(`more than ${rule.max} entries`)
      value.slice(0, rule.max + 1).forEach((v, i) => check(rule.item, v, `${path}[${i}]`, opts, errors))
      return
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) { fail('not an object'); return }
      const obj = value as Record<string, unknown>
      for (const key of Object.keys(obj)) {
        if (!(key in rule.fields)) errors.push(`${path ? path + '.' : ''}${key}: field is not allowed`)
      }
      for (const key of rule.required ?? []) {
        if (!(key in obj) || obj[key] === undefined) errors.push(`${path ? path + '.' : ''}${key}: required field is missing`)
      }
      for (const [key, sub] of Object.entries(rule.fields)) {
        if (obj[key] !== undefined) check(sub, obj[key], path ? `${path}.${key}` : key, opts, errors)
      }
      return
    }
  }
}

/** Is this digest made only of allowed shapes? */
export function validateDigest(digest: unknown, opts: FirewallOptions): FirewallResult {
  const errors: string[] = []
  check(DIGEST, digest, '', opts, errors)
  return { ok: errors.length === 0, errors }
}

/** Throws unless the digest passes. Use right before anything is sent, stored or shown to a model. */
export function assertSafeDigest(digest: unknown, opts: FirewallOptions): void {
  const r = validateDigest(digest, opts)
  if (!r.ok) throw new Error(`Digest rejected by the privacy firewall: ${r.errors.slice(0, 5).join('; ')}`)
}
