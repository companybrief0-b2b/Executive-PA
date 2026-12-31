// Tests for the internal-data privacy core. Run with: npm run test:internal-data
//
// The heart of it: fake amounts, customer names, employee names and order IDs are planted
// in a synthetic dataset, and the tests fail if any of them can be found in the digest, can
// pass the firewall, or can be read from the encrypted vault.

import assert from 'node:assert'
import { guessMapping, parseAmount, parseDate, toRows, normalizeName, sensitiveHeaders } from '../lib/internal-data/parse'
import { computeDigest, namesIn } from '../lib/internal-data/metrics'
import { validateDigest, assertSafeDigest } from '../lib/internal-data/firewall'
import { deriveKeys, tokenFor, sealVault, openVault, newSalt, fromB64, passphraseProblem } from '../lib/internal-data/vault'
import { shareBand, growthBand, ratioBand, coverageBand } from '../lib/internal-data/bands'
import { buildUpload, matchWatch } from '../lib/internal-data/build'
import { observe } from '../lib/internal-data/observations'
import type { DatasetRows, Row, Digest } from '../lib/internal-data/types'

let passed = 0
const test = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); passed++; console.log(`  ok  ${name}`) } catch (e) { console.log(`FAIL  ${name}\n      ${(e as Error).message}`); process.exitCode = 1 }
}
const d = (iso: string) => new Date(`${iso}T00:00:00Z`)

// ── Planted values that must never leave ──────────────────────────────────────
const CUSTOMERS = [
  ['ZZCANARY Orion Dynamics Ltd', 41], ['ZZCANARY Helix Aerospace Inc.', 25], ['ZZCANARY Northwind Labs', 15],
  ['ZZCANARY Quill & Sons GmbH', 8], ['ZZCANARY Brightmoor Co', 5], ['ASML Holding N.V.', 3], ['ZZCANARY Tessera Ltd', 2], ['ZZCANARY Vantor', 1],
] as const
const NEW_CUSTOMER = 'ZZCANARY Freshstart Ltd'     // revenue only in the last four quarters
const LAPSED_CUSTOMER = 'ZZCANARY Faded Corp'       // revenue stopped before the last two quarters
const EMPLOYEES = ['Dana Employeeperson', 'Avi Salesrep']
const ORDER_IDS = ['SO-48151623', 'SO-99887766']
const CANARY_AMOUNT = 7654321.55

function synthetic(): DatasetRows {
  const revenue: Row[] = [], bookings: Row[] = [], backlog: Row[] = []
  // Quarters 2024-Q1 .. 2026-Q3. Each year is 20% above the year before, so year-on-year is +20%.
  for (let year = 2024; year <= 2026; year++) {
    for (let q = 1; q <= 4; q++) {
      if (year === 2026 && q === 4) continue
      const growth = 1.2 ** (year - 2024)
      const month = (q - 1) * 3 + 1
      const date = d(`${year}-${String(month).padStart(2, '0')}-15`)
      for (const [name, base] of CUSTOMERS) {
        revenue.push({ customer: name, date, amount: base * 1000 * growth, segment: base > 20 ? 'Aerospace' : 'Industrial', region: base > 10 ? 'Israel' : 'Germany' })
        bookings.push({ customer: name, date, amount: base * 1000 * growth * 0.9 })
      }
      const idx = (year - 2024) * 4 + q
      if (idx >= 6) revenue.push({ customer: NEW_CUSTOMER, date, amount: 3000 * growth })     // from 2025-Q2
      if (idx <= 5) revenue.push({ customer: LAPSED_CUSTOMER, date, amount: 3000 * growth })  // stops after 2025-Q1
    }
  }
  // Backlog: four months of recent revenue, a quarter of it due within 90 days.
  const lqRevenue = (q: number) => revenue.filter(r => r.date && r.date.getUTCFullYear() === 2026 && Math.floor(r.date.getUTCMonth() / 3) === q).reduce((s, r) => s + r.amount, 0)
  const monthly = (lqRevenue(2) + lqRevenue(1)) / 6
  backlog.push({ customer: CUSTOMERS[0][0], date: d('2026-12-20'), amount: monthly })       // due within 90 days of 2026-12-01
  backlog.push({ customer: CUSTOMERS[1][0], date: d('2027-06-30'), amount: monthly * 3 })
  // A row carrying the planted amount, to prove it never surfaces.
  backlog.push({ customer: CUSTOMERS[2][0], date: d('2027-07-30'), amount: 0 })
  revenue.push({ customer: CUSTOMERS[3][0], date: d('2023-02-02'), amount: CANARY_AMOUNT })
  return { revenue, bookings, backlog }
}

const ASOF = d('2026-12-01')

async function makeDigest(data = synthetic(), watch: string[] = ['ASML']) {
  const salt = newSalt()
  const keys = await deriveKeys('correct horse battery staple', salt, 1000)
  const { customers, segments, regions } = namesIn(data)
  const ct = new Map<string, string>(), st = new Map<string, string>(), rt = new Map<string, string>()
  for (const k of customers.keys()) ct.set(k, await tokenFor(keys, 'c', k))
  for (const k of segments.keys()) st.set(k, await tokenFor(keys, 's', k))
  for (const k of regions.keys()) rt.set(k, await tokenFor(keys, 'r', k))
  const digest = computeDigest(data, {
    asOf: ASOF,
    customerToken: k => ct.get(k)!,
    groupToken: (kind, k) => (kind === 'segment' ? st : rt).get(k)!,
    watch: name => watch.find(w => normalizeName(name).includes(normalizeName(w))) ?? null,
  })
  return { digest, keys, salt, customers, segments, regions }
}

async function main() {
  // ── Reading files ──────────────────────────────────────────────────────────
  await test('amounts in the formats ERP exports use', () => {
    const cases: [unknown, number | null][] = [
      [1234.5, 1234.5], ['1,234.50', 1234.5], ['1.234,50', 1234.5], ['(1,234)', -1234], ['-1234', -1234], ['1234-', -1234],
      ['₪ 12,500', 12500], ['$1.2K', 1200], ['2.5M', 2500000], ['1,234,567', 1234567], ['12,5', 12.5], ['abc', null], ['', null], [null, null], [NaN, null],
    ]
    for (const [input, want] of cases) assert.strictEqual(parseAmount(input), want, `parseAmount(${JSON.stringify(input)})`)
  })

  await test('dates in the formats ERP exports use', () => {
    const iso = (v: unknown) => parseDate(v)?.toISOString().slice(0, 10) ?? null
    assert.strictEqual(iso('2026-03-05'), '2026-03-05')
    assert.strictEqual(iso('31/12/2026'), '2026-12-31')
    assert.strictEqual(iso('12/31/2026'), '2026-12-31')
    assert.strictEqual(iso('05/06/2026'), '2026-06-05')          // day first when ambiguous
    assert.strictEqual(iso('05.06.26'), '2026-06-05')
    assert.strictEqual(iso('Dec 2026'), '2026-12-01')
    assert.strictEqual(iso(46023), '2026-01-01')                  // Excel serial (day 1 = 1 Jan 1900 in Excel's counting)
    assert.strictEqual(iso(25569), '1970-01-01')
    assert.strictEqual(iso('31/02/2026'), null)
    assert.strictEqual(iso('not a date'), null)
    assert.strictEqual(iso(5), null)
  })

  await test('column guessing, in English and Hebrew, never picks a personal column', () => {
    const en = guessMapping(['Doc No', 'Customer Name', 'Sales Rep', 'Invoice Date', 'Net Sales', 'Country', 'Product Line', 'Employee Email'])
    assert.deepStrictEqual(en, { customer: 'Customer Name', amount: 'Net Sales', date: 'Invoice Date', segment: 'Product Line', region: 'Country' })
    const he = guessMapping(['מספר חשבונית', 'שם לקוח', 'תאריך חשבונית', 'סכום', 'איש מכירות'])
    assert.strictEqual(he.customer, 'שם לקוח'); assert.strictEqual(he.amount, 'סכום'); assert.strictEqual(he.date, 'תאריך חשבונית')
    assert.deepStrictEqual(sensitiveHeaders(['Doc No', 'Sales Rep', 'Employee Email', 'Phone', 'Net Sales', 'איש מכירות']), ['Sales Rep', 'Employee Email', 'Phone', 'איש מכירות'])
  })

  await test('unmapped columns are never read and are reported as ignored', () => {
    const rows = [
      { Customer: 'Acme Ltd', Net: '1,000', Date: '2026-01-05', Rep: EMPLOYEES[0], Order: ORDER_IDS[0] },
      { Customer: '', Net: '5', Date: '2026-01-05', Rep: 'x', Order: 'y' },
      { Customer: 'Acme', Net: 'n/a', Date: '2026-01-05', Rep: 'x', Order: 'y' },
    ]
    const r = toRows(rows, { customer: 'Customer', amount: 'Net', date: 'Date', segment: null, region: null })
    assert.strictEqual(r.rows.length, 1); assert.strictEqual(r.skipped, 2)
    assert.deepStrictEqual(r.ignoredColumns.sort(), ['Order', 'Rep'])
    assert.ok(!JSON.stringify(r.rows).includes(EMPLOYEES[0]) && !JSON.stringify(r.rows).includes(ORDER_IDS[0]))
  })

  await test('the same customer written differently is one customer', () => {
    assert.strictEqual(normalizeName('Acme Ltd.'), normalizeName('ACME LIMITED'))
    assert.strictEqual(normalizeName('Quill & Sons GmbH'), normalizeName('quill sons'))
    assert.notStrictEqual(normalizeName('Acme'), normalizeName('Acne'))
  })

  await test('bands put values where they belong', () => {
    assert.strictEqual(shareBand(0.41), '40-50%'); assert.strictEqual(shareBand(0.019), 'under 2%'); assert.strictEqual(shareBand(0.9), 'over 50%')
    assert.strictEqual(growthBand(-0.3), 'down more than 25%'); assert.strictEqual(growthBand(0), 'flat (within 2%)'); assert.strictEqual(growthBand(0.2), 'up 15-25%')
    assert.strictEqual(ratioBand(0.9), '0.8 to 0.95'); assert.strictEqual(ratioBand(1), '0.95 to 1.05'); assert.strictEqual(coverageBand(4), '3-6 months')
  })

  // ── The digest ─────────────────────────────────────────────────────────────
  const { digest, keys, salt, customers } = await makeDigest()

  await test('digest metrics match what the data says', () => {
    assert.strictEqual(digest.window.latest_quarter, '2026-Q3')
    assert.strictEqual(digest.revenue?.yoy, 'up 15-25%')
    assert.strictEqual(digest.revenue?.ltm_growth, 'up 15-25%')
    assert.strictEqual(digest.revenue?.qoq, 'flat (within 2%)')
    assert.strictEqual(digest.bookings?.yoy, 'up 15-25%')
    assert.strictEqual(digest.book_to_bill?.last_quarter, '0.8 to 0.95')
    assert.strictEqual(digest.book_to_bill?.quarters_below_1, 4)
    assert.strictEqual(digest.backlog?.coverage, '3-6 months')
    assert.strictEqual(digest.concentration?.top1, '30-40%')        // 41 of 103 once the new customer is counted
    assert.strictEqual(digest.concentration?.top3, 'over 50%')
    assert.strictEqual(digest.concentration?.level, 'moderate')
    assert.strictEqual(digest.concentration?.customers, 'fewer than 10')   // eight regular customers plus one new
    assert.strictEqual(digest.customers?.suppressed, false)
    assert.strictEqual(digest.customers?.top.length, 6)           // top five plus the watched customer further down
    assert.strictEqual(digest.customers?.top[5].watch, 'ASML')
    assert.strictEqual(digest.customers?.top[5].share, '2-5%')
    assert.strictEqual(digest.customers?.top[0].rank, 1)
    assert.ok(digest.customers?.lapsed, 'a customer that stopped buying is reported as lapsed')
    assert.strictEqual(digest.mix?.segments?.length, 2)
    assert.strictEqual(digest.mix?.regions?.length, 2)
  })

  await test('only customers on the watch list carry a name', async () => {
    const wide = await makeDigest(synthetic(), ['ASML'])
    // ASML is only 3% of revenue, outside the top five, but on the watch list so its exposure is included.
    assert.ok(JSON.stringify(wide.digest).includes('ASML'))
    const off = await makeDigest(synthetic(), [])
    assert.ok(!JSON.stringify(off.digest).includes('ASML'))
    assert.strictEqual(off.digest.customers?.top.length, 5)
    const data = synthetic()
    data.revenue = data.revenue!.map(r => (r.customer === CUSTOMERS[0][0] ? { ...r, customer: 'ASML Holding N.V.' } : r)).filter(r => r.customer !== 'ASML Holding N.V.' || r.date)
    const named = await makeDigest(data, ['ASML'])
    assert.strictEqual(named.digest.customers?.top.find(c => c.watch)?.watch, 'ASML')
    assert.strictEqual(validateDigest(named.digest, { watchList: ['ASML'] }).ok, true)
    assert.strictEqual(validateDigest(named.digest, { watchList: ['SOMEONE ELSE'] }).ok, false)   // not on this company's list
  })

  await test('too few customers: no single customer is described', async () => {
    const data = synthetic()
    const keep = new Set<string>([CUSTOMERS[0][0], CUSTOMERS[1][0], CUSTOMERS[2][0]])
    const few: DatasetRows = {
      revenue: data.revenue!.filter(r => keep.has(r.customer)), bookings: data.bookings!.filter(r => keep.has(r.customer)), backlog: data.backlog!.filter(r => keep.has(r.customer)),
    }
    const r = await makeDigest(few)
    assert.strictEqual(r.digest.customers?.suppressed, true)
    assert.deepStrictEqual(r.digest.customers?.top, [])
  })

  await test('a file with only backlog still works', async () => {
    const r = await makeDigest({ backlog: synthetic().backlog })
    assert.ok(r.digest.window.latest_quarter)
    assert.strictEqual(r.digest.revenue, undefined)
    assert.strictEqual(validateDigest(r.digest, { watchList: [] }).ok, true)
  })

  await test('with less than two years of data, no customer trend or "new" claim is made', async () => {
    const data = synthetic()
    const recent = (r: Row) => !!r.date && r.date >= d('2025-10-01')
    const half: DatasetRows = { revenue: data.revenue!.filter(recent), bookings: data.bookings!.filter(recent), backlog: data.backlog }
    const r = await makeDigest(half)
    assert.strictEqual(r.digest.revenue?.ltm_growth, undefined)              // no prior year to compare with
    assert.strictEqual(r.digest.revenue?.qoq, 'flat (within 2%)')            // what can be said, is
    for (const c of r.digest.customers?.top ?? []) {
      assert.strictEqual(c.revenue_trend, undefined); assert.strictEqual(c.bookings_trend, undefined)
      assert.ok(!c.flags.includes('new'))
    }
    assert.strictEqual(r.digest.customers?.lapsed, undefined)
    assert.strictEqual(validateDigest(r.digest, { watchList: ['ASML'] }).ok, true)
  })

  // ── Nothing sensitive in the output ───────────────────────────────────────
  await test('no planted name, employee, order ID or amount appears in the digest', () => {
    const json = JSON.stringify(digest)
    for (const [name] of CUSTOMERS) assert.ok(!json.includes(name), `customer name leaked: ${name}`)
    for (const bad of [NEW_CUSTOMER, LAPSED_CUSTOMER, ...EMPLOYEES, ...ORDER_IDS, 'ZZCANARY', 'Orion', 'Aerospace', 'Industrial', 'Israel', 'Germany']) {
      assert.ok(!json.includes(bad), `leaked: ${bad}`)
    }
    for (const frag of ['7654321', '765432', '7,654,321', '41000', '41,000']) assert.ok(!json.includes(frag), `amount fragment leaked: ${frag}`)
    // The only digits in the digest are years, dates, quarters, ranks, small counts and band edges.
    const withoutAllowed = json.replace(/\d{4}-\d{2}-\d{2}/g, '').replace(/\d{4}-Q\d/g, '').replace(/_[0-9a-f]{12}/g, '').replace(/\d+(?:\.\d+)?(?:-\d+)?%?/g, '#')
    assert.ok(!/\d{4,}/.test(withoutAllowed))
  })

  await test('every key in the digest comes from the allowed set', () => {
    const allowed = new Set(['version', 'as_of', 'window', 'latest_quarter', 'quarters_available', 'revenue', 'bookings', 'qoq', 'yoy', 'ltm_growth', 'book_to_bill', 'last_quarter', 'ltm', 'quarters_below_1', 'backlog', 'coverage', 'due_within_90_days', 'concentration', 'top1', 'top3', 'top5', 'level', 'customers', 'suppressed', 'top', 'lapsed', 'count', 'prior_share', 'token', 'rank', 'share', 'revenue_trend', 'bookings_trend', 'backlog_share', 'watch', 'flags', 'mix', 'segments', 'regions', 'trend'])
    const keys = new Set<string>()
    const walk = (v: unknown) => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.add(k); walk(x) } }
    walk(digest)
    for (const k of keys) assert.ok(allowed.has(k), `unexpected key: ${k}`)
    for (const forbidden of ['amount', 'name', 'customer', 'employee', 'revenue_amount', 'value', 'total']) assert.ok(!keys.has(forbidden))
  })

  // ── The firewall ───────────────────────────────────────────────────────────
  const watchList = ['ASML']
  const clone = () => JSON.parse(JSON.stringify(digest)) as Digest & Record<string, unknown>

  await test('firewall accepts the real digest, also after a JSON round trip', () => {
    const r = validateDigest(JSON.parse(JSON.stringify(digest)), { watchList })
    assert.deepStrictEqual(r.errors, []); assert.strictEqual(r.ok, true)
    assertSafeDigest(digest, { watchList })
  })

  await test('firewall rejects every kind of smuggled value', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests deliberately corrupt the shape
    const attempts: [string, (x: any) => void][] = [
      ['an extra field with an amount', x => { x.revenue.amount = 7654321 }],
      ['an exact percentage instead of a band', x => { x.concentration.top1 = '41.3%' }],
      ['a number where a band belongs', x => { x.revenue.yoy = 0.2 }],
      ['a customer name instead of a coded label', x => { x.customers.top[0].token = 'ZZCANARY Orion Dynamics Ltd' }],
      ['a name in the watch field that is not on the list', x => { x.customers.top[0].watch = 'ZZCANARY Orion Dynamics Ltd' }],
      ['a free-text note', x => { x.note = 'Orion renews in March for 1.2M' }],
      ['a coded label with the wrong prefix', x => { x.customers.top[0].token = x.mix.segments[0].token }],
      ['a fractional count', x => { x.window.quarters_available = 11.5 }],
      ['a huge count', x => { x.window.quarters_available = 7654321 }],
      ['an employee name in a list', x => { x.customers.top[0].flags = ['Dana Employeeperson'] }],
      ['too many customers described', x => { x.customers.top = Array.from({ length: 21 }, () => x.customers.top[0]) }],
      ['a missing required field', x => { delete x.window }],
      ['a string where an object belongs', x => { x.backlog = '3-6 months' }],
      ['a date that is not a date', x => { x.as_of = 'Q3 revenue was 7.6M' }],
      ['a nested unknown field', x => { x.customers.top[0].contact = { email: 'a@b.com' } }],
      ['null in place of a band', x => { x.revenue.qoq = null }],
    ]
    for (const [label, mutate] of attempts) {
      const x = clone(); mutate(x)
      const r = validateDigest(x, { watchList })
      assert.strictEqual(r.ok, false, `accepted: ${label}`)
      // The error text points at the field and never repeats the value it rejected.
      assert.ok(!r.errors.join(' ').includes('7654321') && !r.errors.join(' ').includes('Orion'), `error text echoed the value: ${label}`)
    }
    assert.throws(() => assertSafeDigest({ ...digest, amount: 1 }, { watchList }), /rejected by the privacy firewall/)
  })

  await test('firewall rejects things that are not digests at all', () => {
    for (const bad of [null, undefined, 'text', 42, [], { version: 1 }, { raw: [{ customer: 'x', amount: 1 }] }]) {
      assert.strictEqual(validateDigest(bad, { watchList }).ok, false)
    }
  })

  // ── The vault ──────────────────────────────────────────────────────────────
  await test('coded labels are stable, distinct and carry no name', async () => {
    const a = await tokenFor(keys, 'c', normalizeName('Acme Ltd')), b = await tokenFor(keys, 'c', normalizeName('ACME LIMITED'))
    assert.strictEqual(a, b); assert.match(a, /^c_[0-9a-f]{12}$/)
    assert.notStrictEqual(a, await tokenFor(keys, 'c', normalizeName('Acme Two')))
    assert.notStrictEqual(a, await tokenFor(keys, 's', normalizeName('Acme Ltd')))
    const otherPass = await deriveKeys('a different passphrase entirely', salt, 1000)
    assert.notStrictEqual(a, await tokenFor(otherPass, 'c', normalizeName('Acme Ltd')))      // cannot be recomputed without the passphrase
    const otherSalt = await deriveKeys('correct horse battery staple', newSalt(), 1000)
    assert.notStrictEqual(a, await tokenFor(otherSalt, 'c', normalizeName('Acme Ltd')))
  })

  await test('the encrypted vault round-trips and hides every name', async () => {
    const names: Record<string, string> = {}
    for (const [k, v] of customers) names[await tokenFor(keys, 'c', k)] = v
    const record = await sealVault(keys, salt, names, 1000)
    const stored = JSON.stringify(record)
    for (const [name] of CUSTOMERS) assert.ok(!stored.includes(name), 'plain name in stored vault')
    const raw = Buffer.from(fromB64(record.ciphertext)).toString('latin1')
    for (const [name] of CUSTOMERS) assert.ok(!raw.includes(name.slice(0, 10)), 'name fragment readable in ciphertext')
    const opened = await openVault('correct horse battery staple', record)
    assert.deepStrictEqual(opened.names, names)
    assert.strictEqual(await tokenFor(opened.keys, 'c', normalizeName('ZZCANARY Orion Dynamics Ltd')), await tokenFor(keys, 'c', normalizeName('ZZCANARY Orion Dynamics Ltd')))
  })

  await test('a wrong passphrase opens nothing, and a changed ciphertext is detected', async () => {
    const record = await sealVault(keys, salt, { c_000000000000: 'Secret Customer' }, 1000)
    await assert.rejects(() => openVault('not the right passphrase', record), /Wrong passphrase/)
    const bytes = fromB64(record.ciphertext); bytes[0] ^= 1
    await assert.rejects(() => openVault('correct horse battery staple', { ...record, ciphertext: Buffer.from(bytes).toString('base64') }), /Wrong passphrase/)
  })

  await test('sealing twice never produces the same ciphertext', async () => {
    const a = await sealVault(keys, salt, { c_000000000000: 'Same' }, 1000), b = await sealVault(keys, salt, { c_000000000000: 'Same' }, 1000)
    assert.notStrictEqual(a.iv, b.iv); assert.notStrictEqual(a.ciphertext, b.ciphertext)
  })

  await test('weak passphrases are refused', () => {
    assert.ok(passphraseProblem('short'))
    assert.ok(passphraseProblem('aaaaaaaaaaaaaaaa'))
    assert.strictEqual(passphraseProblem('correct horse battery staple'), null)
  })

  // ── The whole browser pipeline ─────────────────────────────────────────────
  const PASS = 'correct horse battery staple'
  const upload = (extra: Partial<Parameters<typeof buildUpload>[0]> = {}) =>
    buildUpload({ data: synthetic(), passphrase: PASS, vault: null, watchList: ['ASML'], tagWatchList: true, asOf: ASOF, iterations: 1000, ...extra })

  await test('first upload: digest passes the firewall, names are only in the encrypted vault', async () => {
    const r = await upload()
    assert.strictEqual(validateDigest(r.digest, { watchList: ['ASML'] }).ok, true)
    const sent = JSON.stringify({ digest: r.digest, vault: r.vault })
    for (const [name] of CUSTOMERS) assert.ok(!sent.includes(name), 'name in what would be sent: ' + name)
    for (const bad of [...EMPLOYEES, ...ORDER_IDS, 'ZZCANARY', '7654321']) assert.ok(!sent.includes(bad))
    const opened = await openVault(PASS, r.vault)
    assert.ok(Object.values(opened.names).includes('ZZCANARY Orion Dynamics Ltd'))
    assert.strictEqual(r.stats.customers, 10)
  })

  await test('second upload: same passphrase gives the same coded labels and merges new names', async () => {
    const first = await upload()
    const again = await upload({ vault: first.vault })
    assert.deepStrictEqual(again.digest.customers?.top.map(c => c.token), first.digest.customers?.top.map(c => c.token))
    assert.strictEqual(again.stats.newNames, 0)
    const more = synthetic()
    more.revenue!.push({ customer: 'ZZCANARY Brandnew Partners', date: d('2026-08-01'), amount: 500 })
    const third = await upload({ vault: again.vault, data: more })
    assert.strictEqual(third.stats.newNames, 1)
    const names = Object.values((await openVault(PASS, third.vault)).names)
    assert.ok(names.includes('ZZCANARY Brandnew Partners') && names.includes('ZZCANARY Orion Dynamics Ltd'))
  })

  await test('a wrong passphrase cannot add to the vault', async () => {
    const first = await upload()
    await assert.rejects(() => upload({ vault: first.vault, passphrase: 'a completely different one' }), /Wrong passphrase/)
  })

  await test('watch-list tagging is optional, and only names from the list can appear', async () => {
    const data = synthetic()
    data.revenue = data.revenue!.map(r => (r.customer === CUSTOMERS[0][0] ? { ...r, customer: 'ASML Holding N.V.' } : r))
    data.bookings = data.bookings!.map(r => (r.customer === CUSTOMERS[0][0] ? { ...r, customer: 'ASML Holding N.V.' } : r))
    const on = await upload({ data, tagWatchList: true })
    assert.deepStrictEqual(on.stats.watchMatches, ['ASML'])
    assert.strictEqual(on.digest.customers?.top[0].watch, 'ASML')
    const off = await upload({ data, tagWatchList: false })
    assert.ok(!JSON.stringify(off.digest).includes('ASML'))
    assert.deepStrictEqual(off.stats.watchMatches, [])
  })

  await test('watch-list matching tolerates Ltd and spelling of the legal form', () => {
    assert.strictEqual(matchWatch('ASML Holding N.V.', ['ASML']), 'ASML')
    assert.strictEqual(matchWatch('Lockheed Martin Corporation', ['Lockheed Martin']), 'Lockheed Martin')
    assert.strictEqual(matchWatch('Siemens AG', ['Siemens']), 'Siemens')
    assert.strictEqual(matchWatch('Acme Ltd', ['ASML', 'Siemens']), null)
    assert.strictEqual(matchWatch('AB', ['AB Volvo']), null)       // too short to match safely
  })

  await test('observations are built from bands only and never contain a name or an amount', async () => {
    const r = await upload()
    const obs = observe(r.digest, (_t, rank) => 'Customer ' + (rank ?? '?'))
    const text = obs.map(o => o.text).join(' ')
    assert.ok(text.includes('Revenue over the last twelve months is up 15-25%'))
    assert.ok(text.includes('below revenue for 4 quarters in a row'))
    assert.ok(text.includes('Backlog covers 3-6 months'))
    assert.ok(!text.includes('Customers that bought the year before'), 'a tiny lapsed customer is not worth a warning')
    const big = JSON.parse(JSON.stringify(r.digest)) as Digest
    big.customers!.lapsed = { count: '10-24', prior_share: '10-15%' }
    assert.ok(observe(big, () => 'x').some(o => o.text.includes('made up 10-15% of that year')))
    for (const [name] of CUSTOMERS) assert.ok(!text.includes(name))
    assert.ok(!/\d{4,}/.test(text.replace(/\d{4}-Q\d/g, '')))
    assert.ok(obs.every(o => ['watch', 'good', 'note'].includes(o.tone)))
  })

  await test('a quiet company produces no alarming observations', async () => {
    const calm = await makeDigest()
    const copy = JSON.parse(JSON.stringify(calm.digest)) as Digest
    copy.book_to_bill = { last_quarter: '1.05 to 1.2', quarters_below_1: 0 }
    copy.backlog = { coverage: '6-9 months' }
    copy.concentration = { top1: '10-15%', top3: '25-30%', top5: '40-50%', level: 'low', customers: '25-99' }
    copy.customers = { suppressed: false, top: [], }
    copy.revenue = { ltm_growth: 'up 5-10%' }
    const obs = observe(copy, () => 'x')
    assert.ok(obs.every(o => o.tone !== 'watch'), obs.filter(o => o.tone === 'watch').map(o => o.text).join(' | '))
  })

  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`)
}

main().catch(e => { console.error(e); process.exitCode = 1 })
