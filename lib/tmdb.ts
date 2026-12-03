// Utility to fetch data from TMDB API
// Usage: fetchFromTMDB(endpoint: string, params?: Record<string, string | number>)

const TMDB_API_KEY = process.env.NEXT_PUBLIC_TMDB_API_KEY || ''
const TMDB_BASE_URL = 'https://api.themoviedb.org/3'

// Enhanced function for better performance with caching
export async function fetchFromTMDBWithCache(endpoint: string, params: Record<string, string | number> = {}) {
  const url = new URL(`${TMDB_BASE_URL}${endpoint}`)
  url.searchParams.set('api_key', TMDB_API_KEY)
  url.searchParams.set('language', 'en-US')
  
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, String(value))
  }
  
  const res = await fetch(url.toString(), {
    next: { revalidate: 3600 } // Cache for 1 hour
  })
  
  if (!res.ok) throw new Error(`TMDB error: ${res.status}`)
  const data = await res.json()
  return data
}
