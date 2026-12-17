/**
 * The ONLY file in the codebase that reads Supabase credentials.
 * Everything else asks this module whether a backend is configured.
 *
 * With no .env (or blank values) the app runs in demo/mock mode.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = (import.meta.env.VITE_SUPABASE_URL ?? '').trim();
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim();

export const supabaseConfig: { url: string; anonKey: string } | null =
  url && anonKey ? { url, anonKey } : null;

export const isBackendConfigured = supabaseConfig !== null;

/** Shared client, or null in demo mode. No auth/accounts — access goes through RPCs. */
export const supabase: SupabaseClient | null = supabaseConfig
  ? createClient(supabaseConfig.url, supabaseConfig.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null;

/**
 * Public VAPID key for Web Push turn alerts (base64url). Not a secret, but it
 * is deployment config, so it is read here with the rest of the env. Empty =
 * turn alerts are not configured and the UI hides them.
 */
export const vapidPublicKey: string = (import.meta.env.VITE_VAPID_PUBLIC_KEY ?? '').trim();
