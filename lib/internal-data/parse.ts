// Reading an internal file (an ERP export or spreadsheet) into rows. Pure functions, no
// network: they run in the browser (and in the on-site connector), never on the server.

import type { ColumnMapping, Row } from './types'

// ── Headers ───────────────────────────────────────────────────────────────────

const clean = (h: unknown) => String(h ?? '').toLowerCase().replace(/[_\-./\\]+/g, ' ').replace(/\s+/g, ' ').trim()

const SYNONYMS: Record<keyof ColumnMapping, string[]> = {
  customer: ['customer', 'customer name', 'client', 'client name', 'account', 'account name', 'sold to', 'bill to', 'buyer', 'cust', 'cust name', 'לקוח', 'שם לקוח', 'חשבון'],
  date: ['date', 'invoice date', 'order date', 'booking date', 'posting date', 'doc date', 'document date', 'delivery date', 'due date', 'ship date', 'requested date', 'promised date', 'תאריך', 'תאריך חשבונית', 'תאריך הזמנה', 'תאריך אספקה'],
  amount: ['amount', 'total', 'net amount', 'net sales', 'net revenue', 'revenue', 'sales', 'sales amount', 'order value', 'order amount', 'order total', 'booking', 'bookings', 'backlog', 'open amount', 'open value', 'open backlog', 'value', 'invoice amount', 'line total', 'extended price', 'סכום', 'סה"כ', 'מכירות', 'הכנסות', 'ערך', 'סכום פתוח'],
  segment: ['segment', 'product line', 'product group', 'product family', 'division', 'business unit', 'category', 'קו מוצר', 'קבוצת מוצר', 'מגזר'],
  region: ['region', 'country', 'territory', 'area', 'market', 'אזור', 'מדינה', 'שוק'],
}

/** Best guess of which header is which; the reader can change it. */
export function guessMapping(headers: string[]): ColumnMapping {
  const used = new Set<string>()
  const pick = (field: keyof ColumnMapping): string | null => {
    const wanted = SYNONYMS[field]
    // Exact match first, then "contains", so "Net Sales" wins over "Sales Rep".
    for (const exact of [true, false]) {
      for (const h of headers) {
        if (used.has(h)) continue
        const c = clean(h)
        if (isSensitiveHeader(h)) continue
        if (wanted.some(w => (exact ? c === w : c.includes(w) && w.length > 3))) { used.add(h); return h }
      }
    }
    return null
  }
  return { customer: pick('customer'), amount: pick('amount'), date: pick('date'), segment: pick('segment'), region: pick('region') }
}

// Columns that hold people or contact details. They are never read.
const SENSITIVE = /(employee|staff|salesperson|sales rep|sales man|account manager|\brep\b|owner|contact|e-?mail|phone|mobile|tel\b|address|passport|\bssn\b|national id|tax id|vat id|iban|bank|salary|wage|user ?name|\buser\b|created by|approved by|עובד|איש מכירות|סוכן|טלפון|דוא"?ל|אימייל|כתובת|מנהל|משכורת|ת"?ז|חשבון בנק)/i

export function isSensitiveHeader(h: unknown): boolean {
  return SENSITIVE.test(String(h ?? ''))
}

/** Headers in the file that look like personal or contact data. */
export function sensitiveHeaders(headers: string[]): string[] {
  return headers.filter(isSensitiveHeader)
}

// ── Values ────────────────────────────────────────────────────────────────────

/**
 * "1,234.50", "1.234,50", "(1,234)", "-1234", "1234-", "₪ 1,234", "$1.2K" are all amounts.
 * Returns null when the cell is not a number.
 */
export function parseAmount(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v !== 'string') return null
  let s = v.trim()
  if (!s) return null
  let negative = false
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1) }
  if (s.endsWith('-')) { negative = true; s = s.slice(0, -1) }
  if (s.startsWith('-')) { negative = true; s = s.slice(1) }
  let multiplier = 1
  const suffix = s.match(/([kKmMbB])\s*$/)
  if (suffix) { multiplier = { k: 1e3, m: 1e6, b: 1e9 }[suffix[1].toLowerCase() as 'k' | 'm' | 'b']; s = s.slice(0, -1) }
  s = s.replace(/[^\d.,]/g, '')
  if (!s || !/\d/.test(s)) return null
  const lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.')
  if (lastComma > -1 && lastDot > -1) {
    // Whichever comes last is the decimal mark.
    s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '')
  } else if (lastComma > -1) {
    // "1,234" and "1,234,567" are thousands; "12,5" and "1234,56" are decimals.
    const digitsAfter = s.length - lastComma - 1
    s = (s.match(/,/g) ?? []).length > 1 || digitsAfter === 3 ? s.replace(/,/g, '') : s.replace(',', '.')
  } else if ((s.match(/\./g) ?? []).length > 1) {
    s = s.replace(/\./g, '')
  }
  const n = Number(s) * multiplier
  if (!Number.isFinite(n)) return null
  return negative ? -n : n
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

function validDate(y: number, m: number, d: number): Date | null {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCMonth() === m - 1 ? date : null
}

/** Excel serials, Dates, ISO dates, "31/12/2026", "12.31.2026", "Dec 2026". Day-first unless the numbers say otherwise. */
export function parseDate(v: unknown): Date | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : new Date(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate()))
  if (typeof v === 'number') {
    if (v < 20000 || v > 80000) return null
    const ms = Math.round((v - 25569) * 86_400_000) // Excel day 25569 = 1 Jan 1970
    return new Date(Math.floor(ms / 86_400_000) * 86_400_000)
  }
  if (typeof v !== 'string') return null
  const s = v.trim()
  if (!s) return null
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/)
  if (m) return validDate(+m[1], +m[2], +m[3])
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/)
  if (m) {
    const a = +m[1], b = +m[2]
    let y = +m[3]; if (y < 100) y += 2000
    if (a > 12) return validDate(y, b, a)          // 31/12/2026
    if (b > 12) return validDate(y, a, b)          // 12/31/2026
    return validDate(y, b, a)                      // 05/06/2026: day first
  }
  m = s.toLowerCase().match(/^([a-z]{3})[a-z]*[ \-,.]+(\d{4})$/)
  if (m && MONTHS.includes(m[1])) return validDate(+m[2], MONTHS.indexOf(m[1]) + 1, 1)
  return null
}

/** Same customer, written differently ("Acme Ltd." / "ACME LTD" / "Acme"): one key. */
export function normalizeName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[.,'"`()\-_/\\&]+/g, ' ')
    .replace(/\b(ltd|limited|inc|incorporated|corp|corporation|co|company|llc|plc|gmbh|ag|sa|bv|nv|srl|spa|pty|lp|llp|בעמ|בע מ)\b/g, ' ')
    .replace(/בע"מ|בע״מ/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// ── Table to rows ─────────────────────────────────────────────────────────────

export interface ParseResult {
  rows: Row[]
  /** Lines skipped because the customer or amount was missing or not readable. */
  skipped: number
  /** File columns that were not used (and so are discarded). */
  ignoredColumns: string[]
}

/**
 * Turn a table (one object per line, keyed by header) into rows using the chosen mapping.
 * Columns that are not mapped are never read.
 */
export function toRows(records: Record<string, unknown>[], mapping: ColumnMapping): ParseResult {
  const rows: Row[] = []
  let skipped = 0
  const headers = records.length ? Object.keys(records[0]) : []
  const used = new Set(Object.values(mapping).filter((h): h is string => !!h))

  for (const rec of records) {
    const customer = mapping.customer ? String(rec[mapping.customer] ?? '').trim() : ''
    const amount = mapping.amount ? parseAmount(rec[mapping.amount]) : null
    if (!customer || amount === null) { skipped++; continue }
    rows.push({
      customer,
      amount,
      date: mapping.date ? parseDate(rec[mapping.date]) : null,
      segment: mapping.segment ? String(rec[mapping.segment] ?? '').trim() || null : null,
      region: mapping.region ? String(rec[mapping.region] ?? '').trim() || null : null,
    })
  }
  return { rows, skipped, ignoredColumns: headers.filter(h => !used.has(h)) }
}
