import type {
  GrowthBand, ShareBand, RatioBand, CoverageBand, CountBand, ConcentrationLevel, CustomerFlag,
} from './bands'

export type Dataset = 'revenue' | 'bookings' | 'backlog'

/** One line of an internal file, after mapping. Lives only in the browser or on the connector. */
export interface Row {
  customer: string
  /** Invoice / order date; for backlog, the delivery or due date when the file has one. */
  date: Date | null
  amount: number
  segment?: string | null
  region?: string | null
}

export type DatasetRows = Partial<Record<Dataset, Row[]>>

/** Which column of the file means what. Column names are the file's own headers. */
export interface ColumnMapping {
  customer: string | null
  date: string | null
  amount: string | null
  segment: string | null
  region: string | null
}

// ── The digest: the only thing that leaves the computer ──────────────────────
// Every value is a band label, a small count, a date, or a coded label. There is no
// amount, no name, no identifier and no individual transaction in it.

export interface GroupFact {
  /** Coded label, e.g. "s_3fa91c02bb7e". The name is in the encrypted vault. */
  token: string
  share: ShareBand
  trend?: GrowthBand
}

export interface CustomerFact {
  /** Coded label, e.g. "c_9a07d1e45c3b". The name is in the encrypted vault. */
  token: string
  rank: number
  share: ShareBand
  revenue_trend?: GrowthBand
  bookings_trend?: GrowthBand
  backlog_share?: ShareBand
  /** A name from the company's own watch list (already in its profile), when the customer matches one. */
  watch?: string
  flags: CustomerFlag[]
}

export interface Digest {
  version: 1
  /** Date the digest was made (YYYY-MM-DD). */
  as_of: string
  window: {
    /** Latest complete quarter the numbers run to, e.g. "2026-Q3". */
    latest_quarter: string
    quarters_available: number
  }
  revenue?: { qoq?: GrowthBand; yoy?: GrowthBand; ltm_growth?: GrowthBand }
  bookings?: { qoq?: GrowthBand; yoy?: GrowthBand; ltm_growth?: GrowthBand }
  book_to_bill?: { last_quarter?: RatioBand; ltm?: RatioBand; quarters_below_1?: number }
  backlog?: { coverage?: CoverageBand; due_within_90_days?: ShareBand }
  concentration?: {
    top1: ShareBand
    top3: ShareBand
    top5: ShareBand
    level: ConcentrationLevel
    customers: CountBand
  }
  customers?: {
    /** True when there are too few customers to describe any one of them safely. */
    suppressed: boolean
    top: CustomerFact[]
    lapsed?: { count: CountBand; prior_share: ShareBand }
  }
  mix?: { segments?: GroupFact[]; regions?: GroupFact[] }
}
