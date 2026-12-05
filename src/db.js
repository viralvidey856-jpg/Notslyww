const { createClient } = require('@supabase/supabase-js');
const cfg = require('./config');
const db = createClient(cfg.supabaseUrl, cfg.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
async function result(q) { const {data,error}=await q; if(error) throw error; return data; }
async function upsertMember(ctx) {
  const u=ctx.from; const payload={telegram_id:u.id, username:u.username||null, first_name:u.first_name||'', last_name:u.last_name||null, language_code:u.language_code||null, last_seen_at:new Date().toISOString()};
  const inserted=await db.from('members').upsert(payload,{onConflict:'telegram_id',ignoreDuplicates:true}).select().maybeSingle();
  if(inserted.error)throw inserted.error;if(inserted.data)return inserted.data;
  return result(db.from('members').update({username:payload.username,first_name:payload.first_name,last_name:payload.last_name,language_code:payload.language_code,last_seen_at:payload.last_seen_at}).eq('telegram_id',u.id).select().single());
}
async function getMember(id) { return result(db.from('members').select('*').eq('telegram_id',id).maybeSingle()); }
async function updateMember(id, patch) { return result(db.from('members').update(patch).eq('telegram_id',id).select().single()); }
async function logEvent(id, type, detail={}) { return db.from('activity_logs').insert({telegram_id:id,event_type:type,details:detail}); }
async function recordBotError(source,error,context={}) {
  const message=String(error?.stack||error?.message||error||'Unknown error').slice(0,8000);
  const {error:insertError}=await db.from('bot_error_logs').insert({source:String(source).slice(0,100),message,context});
  if(insertError) console.error('Could not persist bot error log:',insertError.message);
}
async function getSettings() { const rows=await result(db.from('bot_settings').select('key,value')); return Object.fromEntries((rows||[]).map(r=>[r.key,r.value])); }
module.exports={db,result,upsertMember,getMember,updateMember,logEvent,getSettings,recordBotError};
