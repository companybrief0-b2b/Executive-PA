// Calling the app's own API from a cron job: the public base URL, and a POST that keeps
// the cron secret across the apex -> www redirect.

/** Public base URL of the app. Deployment URLs (*.vercel.app) sit behind Vercel
 *  Authentication, so internal calls must go to the public domain. */
export function appBaseUrl(request: Request): string {
  const explicit = process.env.NEXT_PUBLIC_APP_URL?.trim()
  if (explicit && /^https?:\/\//.test(explicit) && !/localhost|127\.0\.0\.1/.test(explicit)) {
    return explicit.replace(/\/+$/, '')
  }
  const requestOrigin = new URL(request.url).origin
  if (/localhost|127\.0\.0\.1/.test(requestOrigin)) return requestOrigin
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
  return requestOrigin
}

function sameSite(a: URL, b: URL): boolean {
  const strip = (h: string) => h.replace(/^www\./, '')
  return a.protocol === b.protocol && strip(a.hostname) === strip(b.hostname)
}

/** POST with the cron secret, following redirects by hand. A normal fetch drops the
 *  Authorization header when the apex domain redirects to www, which turns the call
 *  into a 401. The secret is only ever re-sent to the same site. */
export async function postWithSecret(url: string, body: unknown, secret: string): Promise<Response> {
  const origin = new URL(url)
  let target = origin
  for (let hop = 0; hop < 4; hop++) {
    const res = await fetch(target, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json', authorization: `Bearer ${secret}` },
      body: JSON.stringify(body),
    })
    if (![301, 302, 303, 307, 308].includes(res.status)) return res
    const location = res.headers.get('location')
    if (!location) return res
    const next = new URL(location, target)
    if (!sameSite(next, origin)) return res
    target = next
  }
  throw new Error('Too many redirects while dispatching an internal call')
}
