import { createBrowserClient } from '@supabase/ssr'

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Missing Supabase environment variables')
}

// These match the @supabase/ssr defaults; they are spelled out so nobody
// switches them off by accident (turning off autoRefreshToken logs users out
// when the access token expires).
export const supabase = createBrowserClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    flowType: 'pkce',
    detectSessionInUrl: true,
    autoRefreshToken: true,
    persistSession: true,
  },
})

// Database Types
export interface Genre {
  id: string
  name: string
  description?: string
  tmdb_id?: number
}

export interface Movie {
  id: string
  title: string
  description?: string
  release_date?: string
  cover_image_url?: string
  trailer_url?: string
  genre_ids?: string[]
  duration?: number
  published: boolean
  premium: boolean
  created_at: string
  recommend: boolean
  popular: boolean
  latest: boolean
  vj_id?: string
  videolink_url?: string
  video_url?: string
  thumbnail_url?: string
  tmdb_id?: number
}

export interface Series {
  id: string
  title: string
  description?: string
  release_date?: string
  cover_image_url?: string
  created_at: string
  vj_id?: string
  genre_ids?: string[]
  published: boolean
  thumbnail_url?: string
  trailer_url?: string
  tmdb_id?: number
  seasons?: Season[]
}

export interface Season {
  id: string
  series_id: string
  name: string
  order: number
  published: boolean
  created_at: string
  episode_count?: number
  overview?: string
  episodes?: Episode[]
}

export interface Episode {
  id: string
  season_id: string
  title: string
  episode_number: number
  description?: string
  video_url?: string
  videolink_url?: string
  published: boolean
  premium: boolean
  duration?: number
  thumbnail_url?: string
  created_at: string
}

// Extended Episode type with season information for UI display
export interface EpisodeWithSeason extends Episode {
  seasonName: string
  seasonOrder: number
}

export interface VJ {
  id: string
  name: string
  // Add other VJ fields as needed
}

export interface SubscriptionPlan {
  id: string
  name: string
  amount: number
  description: string | null
  duration: string | null
  duration_in_months: number | null
  duration_in_days: number | null
  duration_in_hours: number | null
  recommended: boolean
  sort_order: number
  features: string[]
  active: boolean
  allow_downloads: boolean
}

// Extended Movie type with VJ relation for queries that join VJ data
export interface MovieWithVJ extends Movie {
  vjs?: {
    name: string
  }
}

// Extended Series type with VJ relation for queries that join VJ data
export interface SeriesWithVJ extends Series {
  vjs?: {
    name: string
  }
}