// The Supabase project behind the live leaderboard (schema: supabase/migrations).
// Shared by the app and the relay. Both values are public by design: the key
// can only read the leaderboard. Writing needs SUPABASE_SECRET_KEY, which only
// the relay has.
export const SUPABASE_URL = "https://itgrwyurabycfwzhbuyc.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_hNTGOVOIWIYcmwb5ZeSZgQ_6t6-0pcW";
/** Columns the public may read. */
export const FIGHTER_COLUMNS = "pid,name,color,style,trophies,played,wins,best_wpm";
