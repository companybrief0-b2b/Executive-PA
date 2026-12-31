// Bands: the only way a number from internal data is allowed to leave the browser.
//
// A revenue figure, an order value or an exact percentage never goes to the cloud or to
// a model. A value is turned into one of a small, fixed set of labels ("10-15%",
// "down 5-10%", "2-3 months"). The firewall (firewall.ts) only accepts these exact labels,
// so nothing else can be smuggled through.

export const GROWTH_BANDS = [
  'down more than 25%', 'down 15-25%', 'down 10-15%', 'down 5-10%', 'down 2-5%',
  'flat (within 2%)',
  'up 2-5%', 'up 5-10%', 'up 10-15%', 'up 15-25%', 'up more than 25%',
] as const
export type GrowthBand = typeof GROWTH_BANDS[number]

/** Change as a fraction (-0.12 = down 12%). */
export function growthBand(change: number): GrowthBand {
  if (change < -0.25) return 'down more than 25%'
  if (change < -0.15) return 'down 15-25%'
  if (change < -0.10) return 'down 10-15%'
  if (change < -0.05) return 'down 5-10%'
  if (change < -0.02) return 'down 2-5%'
  if (change <= 0.02) return 'flat (within 2%)'
  if (change <= 0.05) return 'up 2-5%'
  if (change <= 0.10) return 'up 5-10%'
  if (change <= 0.15) return 'up 10-15%'
  if (change <= 0.25) return 'up 15-25%'
  return 'up more than 25%'
}

export const SHARE_BANDS = [
  'under 2%', '2-5%', '5-10%', '10-15%', '15-20%', '20-25%', '25-30%', '30-40%', '40-50%', 'over 50%',
] as const
export type ShareBand = typeof SHARE_BANDS[number]

/** A part of a whole as a fraction (0.12 = 12%). */
export function shareBand(fraction: number): ShareBand {
  if (fraction < 0.02) return 'under 2%'
  if (fraction < 0.05) return '2-5%'
  if (fraction < 0.10) return '5-10%'
  if (fraction < 0.15) return '10-15%'
  if (fraction < 0.20) return '15-20%'
  if (fraction < 0.25) return '20-25%'
  if (fraction < 0.30) return '25-30%'
  if (fraction < 0.40) return '30-40%'
  if (fraction < 0.50) return '40-50%'
  return 'over 50%'
}

/** Book-to-bill: orders received divided by revenue. Around 1 means new orders replace what is delivered. */
export const RATIO_BANDS = ['below 0.8', '0.8 to 0.95', '0.95 to 1.05', '1.05 to 1.2', 'above 1.2'] as const
export type RatioBand = typeof RATIO_BANDS[number]

export function ratioBand(ratio: number): RatioBand {
  if (ratio < 0.8) return 'below 0.8'
  if (ratio < 0.95) return '0.8 to 0.95'
  if (ratio <= 1.05) return '0.95 to 1.05'
  if (ratio <= 1.2) return '1.05 to 1.2'
  return 'above 1.2'
}

/** How many months of revenue the backlog covers. */
export const COVERAGE_BANDS = [
  'under 1 month', '1-2 months', '2-3 months', '3-6 months', '6-9 months', '9-12 months', 'over 12 months',
] as const
export type CoverageBand = typeof COVERAGE_BANDS[number]

export function coverageBand(months: number): CoverageBand {
  if (months < 1) return 'under 1 month'
  if (months < 2) return '1-2 months'
  if (months < 3) return '2-3 months'
  if (months < 6) return '3-6 months'
  if (months < 9) return '6-9 months'
  if (months < 12) return '9-12 months'
  return 'over 12 months'
}

export const COUNT_BANDS = ['fewer than 10', '10-24', '25-99', '100 or more'] as const
export type CountBand = typeof COUNT_BANDS[number]

export function countBand(n: number): CountBand {
  if (n < 10) return 'fewer than 10'
  if (n < 25) return '10-24'
  if (n < 100) return '25-99'
  return '100 or more'
}

export const CONCENTRATION_LEVELS = ['low', 'moderate', 'high'] as const
export type ConcentrationLevel = typeof CONCENTRATION_LEVELS[number]

/** Herfindahl index of the customer shares (0 to 1). */
export function concentrationLevel(hhi: number): ConcentrationLevel {
  if (hhi < 0.15) return 'low'
  if (hhi < 0.25) return 'moderate'
  return 'high'
}

export const CUSTOMER_FLAGS = ['new', 'lapsing'] as const
export type CustomerFlag = typeof CUSTOMER_FLAGS[number]
