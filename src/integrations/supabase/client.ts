import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './types';
import { createDemoClient, isDemoMode } from './demo';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

// Import the supabase client like this:
// import { supabase } from "@/integrations/supabase/client";

// The demo account runs on sample data in this browser, so it needs no server.
const runLocally = isDemoMode() || !SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY;

export const supabase = runLocally
  ? (createDemoClient() as unknown as SupabaseClient<Database>)
  : createClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        storage: localStorage,
        persistSession: true,
        autoRefreshToken: true,
      }
    });
