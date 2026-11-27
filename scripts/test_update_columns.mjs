import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseKey) {
  throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set');
}

const supabase = createClient(supabaseUrl, supabaseKey);

async function testUpdate() {
  const { data: profile } = await supabase.from('profiles').select('id').limit(1).single();
  if (!profile) {
    console.log("No profile found.");
    return;
  }
  
  console.log("Testing update on profile:", profile.id);
  const { data, error } = await supabase
    .from('profiles')
    .update({ 
      watchlist: [],
      watch_history: {} 
    })
    .eq('id', profile.id)
    .select();
    
  if (error) {
    console.error("Update failed:", error.message);
  } else {
    console.log("Update succeeded:", data);
  }
}

testUpdate();
