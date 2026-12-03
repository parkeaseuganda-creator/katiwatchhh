import type { NextRequest } from 'next/server';
import type { User } from '@supabase/supabase-js';
import { supabaseAdmin } from './supabase-admin';

/**
 * Resolve the signed-in user for an API request (server-side only).
 *
 * The access token comes from the `Authorization: Bearer <token>` header, or,
 * for older clients, from `accessToken` in the JSON body. The token is verified
 * with Supabase; a user id sent by the client is never trusted on its own.
 */
export async function getRequestUser(
  request: NextRequest,
  body?: { accessToken?: unknown }
): Promise<User | null> {
  const header = request.headers.get('authorization') || '';
  const headerToken = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const bodyToken = typeof body?.accessToken === 'string' ? body.accessToken : '';
  const token = headerToken || bodyToken;

  if (!token || !supabaseAdmin) return null;

  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data?.user) return null;
  return data.user;
}
