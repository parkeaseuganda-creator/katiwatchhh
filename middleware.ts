import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

export async function middleware(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          // Update request cookies so that the response reflects the refreshed token
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))

          supabaseResponse = NextResponse.next({
            request,
          })

          // Update response cookies so the browser saves the refreshed token
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  // IMPORTANT: Avoid writing any logic between createServerClient and
  // supabase.auth.getUser(). A simple mistake could make it very hard to debug
  // issues with users being randomly logged out.

  // This will refresh the session if the access token has expired and
  // there is a valid refresh token.
  await supabase.auth.getUser()

  return supabaseResponse
}

export const config = {
  matcher: [
    {
      /*
       * Run ONLY on page navigations. Every time this middleware refreshes a
       * session, Supabase rotates the refresh token and the new one exists
       * solely in this response's Set-Cookie header. If the browser discards
       * the response (a cancelled video range request, an aborted prefetch, a
       * dropped mobile connection) it keeps the OLD refresh token, and the
       * next refresh with it is rejected as "already used" -> user logged out.
       *
       * So we skip:
       * - /api/*      : no API route reads the cookie session (they use Bearer
       *                 tokens), and /api/stream receives hundreds of
       *                 abortable range requests per movie
       * - /panel      : the admin panel has its own auth
       * - static files, service workers, manifests, sitemaps
       * - router prefetches (frequently aborted)
       */
      source:
        '/((?!api/|panel|_next/static|_next/image|favicon.ico|sw.js|OneSignalSDKWorker.js|manifest.json|robots.txt|sitemap.*\\.xml|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|map|txt|woff|woff2|mp4|m3u8|mkv)$).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
}
