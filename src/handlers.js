const { Markup } = require('telegraf');
const crypto=require('crypto');
const {db,result,upsertMember,getMember,updateMember,logEvent,getSettings}=require('./db');
const cfg=require('./config');
const BOT_VERSION=require('../package.json').version;
const cashi=require('./cashi');
const sessions=new Map();
const rateBuckets=new Map();
const spamNotified=new Map();
const ADMIN=(id)=>cfg.admins.includes(Number(id));
const iconFor=(label)=>{const x=String(label).toLowerCase();if(/kembali|back|cancel|batal/.test(x))return '⬅️';if(/buat|create/.test(x))return '➕';if(/link|unlink/.test(x))return '🔗';if(/vip/.test(x))return '👑';if(/donasi|donate/.test(x))return '💖';if(/profil|member/.test(x))return '👤';if(/bantuan|help/.test(x))return '❓';if(/telegram|website|pin/.test(x))return '📣';if(/watermark/.test(x))return '💧';if(/statistik/.test(x))return '📊';if(/broadcast/.test(x))return '📢';if(/hapus|delete|blokir/.test(x))return '🗑️';if(/bayar|payment/.test(x))return '💳';if(/selesai|done|simpan/.test(x))return '✅';return '✨';};
const btn=(text,data)=>Markup.button.callback(`${iconFor(text)} ${text}`,data);
const menu=()=>Markup.inlineKeyboard([[btn('All Link','menu:links'),btn('Sub to Unlock','create:start')],[btn('Top 10 Link','menu:top'),btn('Jual / Beli Group VIP','menu:vip_group_market')],[btn('VIP Pass','menu:vip_pass'),btn('Donasi','menu:donate')],[btn('Profil','menu:profile'),btn('Withdraw','menu:withdraw')],[btn('Bantuan & Tutorial','menu:help')]]);
const adminMenu=()=>Markup.inlineKeyboard([[btn('Cek Member','admin:members:0'),btn('Kelola Link','admin:links:0')],[btn('Broadcast','admin:broadcast'),btn('Statistik','admin:stats')],[btn('Paket & Grup VIP','admin:vip')],[btn('Pengaturan Join','admin:join'),btn('Pin & Watermark','admin:branding')],[btn('Daftar Spam','admin:spam'),btn('Diagnostik Bot','admin:diagnostics')],[btn('Withdraw','admin:withdrawals')],[btn('Review Jual Group','admin:group_reviews')],[btn('Panduan Admin','admin:guide')],[btn('Kembali','menu:home')]]);
async function isJoined(ctx) {
  const settings=await getSettings().catch(()=>({}));const chats=Array.isArray(settings.required_chat_ids)?settings.required_chat_ids:cfg.requiredChats;
  if(!chats.length) return true;
  for(const chat of chats){ try { const m=await ctx.telegram.getChatMember(chat,ctx.from.id); if(!['creator','administrator','member'].includes(m.status) && !(m.status==='restricted'&&m.is_member)) return false; } catch(e){ console.error('getChatMember failed',chat,e.message); return false; } }
  return true;
}
async function verify(ctx) {
  const joined=await isJoined(ctx); if(joined) return true;
  const settings=await getSettings().catch(()=>({}));
  const joins=(settings.join_buttons||[]);
  const rows=joins.map(j=>[Markup.button.url(j.title||'Join',j.url)]);
  rows.push([btn('Cek Join','verify:check')]);
  await ctx.reply(settings.join_required_text||'Silakan join channel atau grup terlebih dahulu, lalu tekan Cek Join.',Markup.inlineKeyboard(rows));
  return false;
}
async function requireMember(ctx) {
  const m=await getMember(ctx.from.id);
  if(m?.is_banned){ await ctx.reply('Akun Anda diblokir dari penggunaan bot. Jika merasa tidak melanggar aturan, silakan hubungi admin.'); return false; }
  if(!await verify(ctx)) return false;
  return true;
}
async function showStartPin(ctx) {
  const settings=await getSettings().catch(()=>({}));
  const pinText=String(settings.pin_text||'📣 Join saluran resmi bot').trim();
  if(!pinText)return;
  const pinRows=[];
  if(settings.pin_telegram_url)pinRows.push(Markup.button.url('📢 Telegram',settings.pin_telegram_url));
  if(settings.pin_website_url)pinRows.push(Markup.button.url('🌐 Website',settings.pin_website_url));
  const pinMarkup=pinRows.length?Markup.inlineKeyboard([pinRows]):{};
  try {
    const oldPin=await db.from('dashboard_pins').select('message_id').eq('chat_id',ctx.chat.id).maybeSingle();
    let messageId=oldPin.data?.message_id;
    if(messageId){try{await ctx.telegram.editMessageText(ctx.chat.id,messageId,undefined,pinText,pinMarkup);}catch{messageId=null;}}
    if(!messageId){
      const sent=await ctx.reply(pinText,pinMarkup);
      messageId=sent.message_id;
      await db.from('dashboard_pins').upsert({chat_id:ctx.chat.id,message_id:messageId},{onConflict:'chat_id'});
    }
    await ctx.telegram.pinChatMessage(ctx.chat.id,messageId,{disable_notification:true}).catch(()=>{});
  } catch(e) { console.error('start-only pin failed:',e.message); }
}
async function home(ctx, edit=false) {
  const u=ctx.from; const m=await getMember(u.id); const settings=await getSettings().catch(()=>({}));
  const vip=Boolean(m?.vip_until&&new Date(m.vip_until)>new Date()&&m.status==='vip');const text=`${settings.welcome_text||'👋 Selamat datang! Pilih menu yang ingin digunakan.'}\n\n🆔 ID: ${u.id}\n${vip?'👑 Status: VIP':'👤 Status: Regular'}\n💰 Saldo: Rp${Number(m?.wallet_balance||0).toLocaleString('id-ID')}\n${vip?`🔓 Kuota VIP: ${Number(m.vip_unlock_quota_remaining||0)}/${Number(m.vip_unlock_quota_total||0)} link\n`:`🍀 Kuota gratis hari ini: ${Math.max(0,Number(m?.daily_free_limit||0)-Number(m?.daily_free_used||0))}/${Number(m?.daily_free_limit||0)} link\n`}👇 Silakan pilih menu di bawah.`;
  if(edit&&ctx.callbackQuery) return ctx.editMessageText(text,menu()).catch(()=>ctx.reply(text,menu()));
  return ctx.reply(text,menu());
}
async function createStart(ctx){sessions.set(ctx.from.id,{flow:'create',step:'content',items:[],text:null});await ctx.reply('Silakan kirim teks, link, foto, atau video. Maksimal 5 foto dan 10 video. Setelah selesai tekan Selesai.',Markup.inlineKeyboard([[btn('Selesai','create:finish'),btn('Batal','create:cancel')]]));}
async function showCreatePanel(ctx,linkId,edit=false){
 const l=await result(db.from('links').select('*').eq('id',linkId).eq('owner_id',ctx.from.id).single());
 const old=sessions.get(ctx.from.id)||{};
 const state={flow:'create',step:'panel',linkId,panelMessageId:ctx.callbackQuery?.message?.message_id||old.panelMessageId||null,panelChatId:ctx.chat?.id||ctx.callbackQuery?.message?.chat?.id};
 sessions.set(ctx.from.id,state);
 const body=`⚙️ PENGATURAN SUB UNLOCK\n\nJudul: ${l.title}\nGrup: ${(l.required_groups||[]).join(', ')||'-'}\nChannel: ${(l.required_channels||[]).join(', ')||'-'}\nSosial media: ${(l.required_socials||[]).length}\nTarget share: ${l.required_shares||0}\nPassword: ${l.password_hash?'Aktif':'Tidak ada'}\nAuto hapus: ${Number(l.auto_delete_hours||24)} jam\nMasa link: ${l.expires_at||'Tidak ada'}\n\nPilih pengaturan di bawah.`;
 const markup=Markup.inlineKeyboard([[btn('Judul','link:title'),btn('Grup Telegram','link:group')],[btn('Channel Telegram','link:channel'),btn('Sosial Media','link:social')],[btn('Password','link:password'),btn('Target Share','link:shares')],[btn('Hapus Otomatis','link:autodelete')],[btn('Expired Link','link:expire')],[btn('Done / Bagikan','link:done'),btn('Hapus','link:delete')]]);
 if(state.panelMessageId){try{await ctx.telegram.editMessageText(state.panelChatId,state.panelMessageId,undefined,body,markup);return;}catch(e){}}
 const sent=await ctx.reply(body,markup);state.panelMessageId=sent.message_id;state.panelChatId=sent.chat.id;sessions.set(ctx.from.id,state);
}

async function handleText(ctx){const s=sessions.get(ctx.from.id);if(!s)return false;const text=ctx.message.text;
 if(s.flow==='create'&&s.step==='content'){s.items.push({kind:'text',text});await ctx.reply('Teks diterima. Kirim item berikutnya atau tekan Selesai.');return true;}
 if(s.flow==='link_password'&&s.linkId){const l=await result(db.from('links').select('*').eq('id',s.linkId).eq('is_active',true).single());const hash=crypto.createHash('sha256').update(text).digest('hex');if(hash!==l.password_hash){await ctx.reply('Password salah. Coba lagi.');return true;}sessions.delete(ctx.from.id);return continueTaskUnlock(ctx,l,{passwordVerified:true});}
 if(s.flow==='link_edit'&&s.linkId){
 let patch={};
 if(s.field==='title'){if(!text.trim()){await ctx.reply('Judul tidak boleh kosong.');return true;}patch.title=text.trim().slice(0,120);}
 if(s.field==='group'||s.field==='channel'){
  const current=await result(db.from('links').select('required_groups,required_channels').eq('id',s.linkId).eq('owner_id',ctx.from.id).single());
  const vals=text.trim()==='-'?[]:text.split(',').map(x=>x.trim()).filter(Boolean);
  if(vals.length){const me=ctx.botInfo?.id||(await ctx.telegram.getMe()).id;for(const chat of vals){try{const info=await ctx.telegram.getChat(chat);const botMember=await ctx.telegram.getChatMember(info.id,me);if(!['administrator','creator'].includes(botMember.status)){await ctx.reply(`Maaf, bot belum menjadi admin di ${info.title||info.username||chat}. Tolong jadikan bot sebagai admin terlebih dahulu.`);return true;}}catch(e){await ctx.reply(`Maaf, grup/channel ${chat} tidak dapat diverifikasi. Pastikan ID atau username benar dan bot sudah menjadi admin.`);return true;}}}
  if(s.field==='group'){patch.required_channels=current.required_channels||[];patch.required_groups=vals.slice(0,Math.max(0,2-patch.required_channels.length));}else{patch.required_groups=current.required_groups||[];patch.required_channels=vals.slice(0,Math.max(0,2-patch.required_groups.length));}
 }
 if(s.field==='expire'){const n=Number(text);if(!Number.isFinite(n)||n<=0||n>525600){await ctx.reply('Masukkan jumlah menit yang valid (1 sampai 525600).');return true;}patch.expires_at=new Date(Date.now()+n*60000).toISOString();}
 if(s.field==='password'){patch.password_hash=text.trim()==='-'?null:crypto.createHash('sha256').update(text).digest('hex');await db.from('link_task_progress').delete().eq('link_id',s.linkId);}
 if(s.field==='social'){const rows=text.trim()==='-'?[]:text.split('\n').map(line=>{const [name,url]=line.split('|').map(x=>x.trim());return name&&/^https?:\/\//i.test(url||'')?{name,url}:null;}).filter(Boolean);if(rows.length!==0&&(rows.length<2||rows.length>5)){await ctx.reply('Tambahkan minimal 2 dan maksimal 5 tautan sosial media. Format: YouTube | https://...');return true;}patch.required_socials=rows;await db.from('link_task_progress').delete().eq('link_id',s.linkId);}
 if(s.field==='shares'){const n=Number(text);if(!Number.isInteger(n)||n<0||n>100){await ctx.reply('Masukkan target share 0 sampai 100.');return true;}patch.required_shares=n;}
 if(s.field==='autodelete'){const n=Number(text);if(!Number.isInteger(n)||n<1||n>24){await ctx.reply('Masukkan durasi 1 sampai 24 jam.');return true;}patch.auto_delete_hours=n;}
 const {error}=await db.from('links').update(patch).eq('id',s.linkId).eq('owner_id',ctx.from.id);if(error)throw error;
 const linkId=s.linkId;const panelChatId=s.panelChatId;const panelMessageId=s.panelMessageId;
 sessions.set(ctx.from.id,{flow:'create',step:'panel',linkId,panelChatId,panelMessageId});
 await ctx.deleteMessage().catch(()=>{});await showCreatePanel(ctx,linkId,true);return true;
 }
if(s.flow==='create'&&s.step==='title'){s.title=text.slice(0,120);s.step='configure';await createLink(ctx);return true;}
 if(s.flow==='broadcast'&&s.step==='text'){s.text=text;s.step='target';await ctx.reply('Pilih target siaran:',Markup.inlineKeyboard([[btn('Semua pengguna','bc:users'),btn('Grup/Channel','bc:chats')],[btn('Semua target','bc:all'),btn('Review','bc:review')],[btn('Batal','bc:cancel')]]));return true;}
 if(s.flow==='admin'&&s.step==='join_chats'){const chats=text.trim()==='-'?[]:text.split(',').map(x=>x.trim()).filter(Boolean);const {error}=await db.from('bot_settings').upsert({key:'required_chat_ids',value:chats},{onConflict:'key'});if(error)throw error;sessions.delete(ctx.from.id);await ctx.reply('Daftar grup/channel wajib join berhasil disimpan.');return true;}
 if(s.flow==='admin'&&s.step==='join_buttons'){const buttons=text.split('\n').map(line=>{const [title,url]=line.split('|').map(x=>x.trim());return title&&url&&/^https:\/\/t\.me\//i.test(url)?{title,url}:null;}).filter(Boolean);const {error}=await db.from('bot_settings').upsert({key:'join_buttons',value:buttons},{onConflict:'key'});if(error)throw error;sessions.delete(ctx.from.id);await ctx.reply('Tombol join berhasil disimpan. Format setiap baris: Nama tombol | https://t.me/...');return true;}
 if(s.flow==='admin'&&s.step==='join_text'){const {error}=await db.from('bot_settings').upsert({key:'join_required_text',value:text},{onConflict:'key'});if(error)throw error;sessions.delete(ctx.from.id);await ctx.reply('Teks verifikasi berhasil disimpan.');return true;}
 if(s.flow==='admin'&&s.step==='welcome_text'){const {error}=await db.from('bot_settings').upsert({key:'welcome_text',value:text},{onConflict:'key'});if(error)throw error;sessions.delete(ctx.from.id);await ctx.reply('Teks dashboard berhasil disimpan.');return true;}
 if(s.flow==='admin'&&['pin_text','pin_telegram','pin_website','watermark_text','watermark_url'].includes(s.step)){const keyMap={pin_text:'pin_text',pin_telegram:'pin_telegram_url',pin_website:'pin_website_url',watermark_text:'watermark_text',watermark_url:'watermark_url'};if(['pin_telegram','pin_website','watermark_url'].includes(s.step)&&text.trim()!=='-'&&!/^https:\/\//i.test(text)){await ctx.reply('Kirim tautan https:// yang valid atau - untuk menghapus.');return true;}const value=text.trim()==='-'?'':text;const {error}=await db.from('bot_settings').upsert({key:keyMap[s.step],value},{onConflict:'key'});if(error)throw error;sessions.delete(ctx.from.id);await ctx.reply('✅ Pengaturan berhasil disimpan.');return true;}
  if(s.flow==='admin'&&s.step==='admin_link_title'){const {error}=await db.from('links').update({title:text.slice(0,120)}).eq('id',s.linkId);if(error)throw error;sessions.delete(ctx.from.id);await ctx.reply('Judul link berhasil diubah.');return true;}
 if(s.flow==='admin'&&s.step==='vip_product_edit'){const p=await result(db.from('vip_products').select('*').eq('id',s.productId).single());let patch={};if(s.field==='title')patch.title=text.slice(0,100);if(s.field==='description')patch.description=text.slice(0,1000);if(s.field==='url'){if(!/^https:\/\/t\.me\//i.test(text)){await ctx.reply('Gunakan URL invite https://t.me/...');return true;}patch.destination_url=text;}if(s.field==='price'){const price=Number(text);if(!Number.isInteger(price)||price<2000||price>10000000){await ctx.reply('Harga harus Rp2.000–Rp10.000.000.');return true;}patch.price_amount=price;}const {error}=await db.from('vip_products').update(patch).eq('id',p.id);if(error)throw error;sessions.delete(ctx.from.id);await ctx.reply('Produk VIP berhasil diperbarui.');return true;}
 if(s.flow==='admin'&&s.step==='direct_unlock_price'){const price=Number(text);if(!Number.isInteger(price)||price<2000||price>10000000){await ctx.reply('Harga harus Rp3.000 sampai Rp10.000.000.');return true;}const {error}=await db.from('bot_settings').upsert({key:'direct_unlock_price',value:price},{onConflict:'key'});if(error)throw error;const {error:linkError}=await db.from('links').update({direct_unlock_price:price}).neq('id','00000000-0000-0000-0000-000000000000');if(linkError)throw linkError;sessions.delete(ctx.from.id);await ctx.reply(`Harga langsung akses global berhasil diubah menjadi Rp${price.toLocaleString('id-ID')}. Pengaturan link yang sudah ada ikut diperbarui.`);return true;}
 if(s.flow==='admin'&&s.step==='vip_package_price'){const price=Number(text);if(!Number.isInteger(price)||price<2000||price>10000000){await ctx.reply('Harga harus Rp3.000 sampai Rp10.000.000.');return true;}const {error}=await db.from('vip_packages').update({price_amount:price}).eq('id',s.packageId);if(error)throw error;sessions.delete(ctx.from.id);await ctx.reply('Harga paket VIP berhasil disimpan. Aktifkan paket dari menu Paket VIP Pass.');return true;}
 if(s.flow==='admin'&&s.step==='vip_product_title'){s.product={title:text.slice(0,100)};s.step='vip_product_description';await ctx.reply('Masukkan deskripsi produk VIP:');return true;}
 if(s.flow==='admin'&&s.step==='vip_product_description'){s.product.description=text.slice(0,1000);s.step='vip_product_url';await ctx.reply('Masukkan link invite grup/channel tujuan:');return true;}
 if(s.flow==='admin'&&s.step==='vip_product_url'){if(!/^https:\/\/t\.me\//i.test(text)){await ctx.reply('Gunakan link invite Telegram https://t.me/...');return true;}s.product.destination_url=text;s.step='vip_product_price';await ctx.reply('Masukkan harga dalam rupiah (angka saja):');return true;}
 if(s.flow==='admin'&&s.step==='vip_product_price'){const price=Number(text);if(!Number.isInteger(price)||price<2000||price>10000000){await ctx.reply('Harga harus Rp3.000 sampai Rp10.000.000.');return true;}const {error}=await db.from('vip_products').insert({title:s.product.title,description:s.product.description,destination_url:s.product.destination_url,price_amount:price});if(error)throw error;sessions.delete(ctx.from.id);await ctx.reply('Produk VIP berhasil disimpan.');return true;}
 if(s.flow==='admin'&&s.step==='member_search'){const q=text.replace(/^@/,'').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,64);const {data,error}=await db.from('members').select('*').or(`username.ilike.%${q}%,first_name.ilike.%${q}%,telegram_id.eq.${Number(q)||-1}`).limit(20);if(error)throw error;const rows=(data||[]).map(m=>[btn(`${m.first_name||'Member'} ${m.username?'@'+m.username:''} · ${m.telegram_id}`,'admin:member:'+m.telegram_id)]);await ctx.reply('Hasil member:',Markup.inlineKeyboard(rows.length?rows:[[btn('Tidak ditemukan','admin:members:0')]]));return true;}
 if(s.flow==='admin'&&s.step==='broadcast_caption'){s.caption=text;s.step='target';await ctx.reply('Pilih target:',Markup.inlineKeyboard([[btn('Semua pengguna','bc:users'),btn('Grup/Channel','bc:chats')],[btn('Semua target','bc:all'),btn('Review','bc:review')]]));return true;}

 if(s.flow==='sell_group'){
  if(s.step==='title'){s.data.title=text.trim().slice(0,100);s.step='description';await ctx.reply('Masukkan keterangan grup VIP:',Markup.inlineKeyboard([[btn('Batal','market:cancel')]]));return true;}
  if(s.step==='description'){s.data.description=text.trim().slice(0,1000);s.step='price';await ctx.reply('Masukkan harga Rp15.000–Rp200.000 (angka saja):',Markup.inlineKeyboard([[btn('Batal','market:cancel')]]));return true;}
  if(s.step==='price'){const n=Number(text.replace(/[^\d]/g,''));if(!Number.isInteger(n)||n<15000||n>200000){await ctx.reply('Harga harus Rp15.000–Rp200.000.');return true;}s.data.price_amount=n;s.step='max_members';await ctx.reply('Masukkan maksimal anggota grup (angka, 0 jika tanpa batas):',Markup.inlineKeyboard([[btn('Batal','market:cancel')]]));return true;}
  if(s.step==='max_members'){const n=Number(text);if(!Number.isInteger(n)||n<0||n>1000000){await ctx.reply('Masukkan angka 0 atau jumlah anggota yang valid.');return true;}s.data.max_members=n;s.step='current_members';await ctx.reply('Masukkan jumlah anggota yang sudah bergabung saat ini:',Markup.inlineKeyboard([[btn('Batal','market:cancel')]]));return true;}
  if(s.step==='current_members'){const n=Number(text);if(!Number.isInteger(n)||n<0||n>1000000||(s.data.max_members>0&&n>s.data.max_members)){await ctx.reply('Jumlah anggota tidak valid atau melebihi maksimal anggota.');return true;}s.data.member_count=n;s.step='invite';await ctx.reply('Kirim link undangan Telegram https://t.me/...:',Markup.inlineKeyboard([[btn('Batal','market:cancel')]]));return true;}
  if(s.step==='invite'){if(!/^https:\/\/t\.me\/[A-Za-z0-9_+\/-]+/i.test(text.trim())){await ctx.reply('Link undangan tidak valid.');return true;}s.data.invite_url=text.trim();s.step='chat_id';await ctx.reply('Kirim Chat ID grup/channel. Bot harus sudah menjadi admin:',Markup.inlineKeyboard([[btn('Batal','market:cancel')]]));return true;}
  if(s.step==='chat_id'){try{const me=ctx.botInfo?.id||(await ctx.telegram.getMe()).id;const cm=await ctx.telegram.getChatMember(text.trim(),me);if(!['administrator','creator'].includes(cm.status)){await ctx.reply('Bot belum menjadi admin. Tambahkan bot sebagai admin dahulu.');return true;}const info=await ctx.telegram.getChat(text.trim());const {error}=await db.from('vip_group_listings').insert({seller_id:ctx.from.id,title:s.data.title,description:s.data.description,price_amount:s.data.price_amount,invite_url:s.data.invite_url,group_chat_id:info.id,max_members:s.data.max_members,member_count:s.data.member_count,reserved_count:0,status:'pending'});if(error)throw error;sessions.delete(ctx.from.id);await ctx.reply('Pengajuan jual Group VIP berhasil dikirim dan menunggu persetujuan admin.',Markup.inlineKeyboard([[btn('Dashboard','menu:home')]]));await notifyAdmins(ctx.telegram,`Pengajuan jual Group VIP\nPenjual: ${ctx.from.id}\nJudul: ${s.data.title}\nHarga: ${money(s.data.price_amount)}`,Markup.inlineKeyboard([[btn('Review','admin:group_reviews')]]));}catch(e){console.error(e);await ctx.reply('Chat ID tidak dapat diverifikasi. Pastikan bot sudah menjadi admin dan ID benar.');}return true;}
 }
 if(s.flow==='withdraw_add'){
  if(s.step==='provider'){s.data.provider_name=text.trim().slice(0,80);s.step='number';await ctx.reply('Masukkan nomor rekening/e-wallet:',Markup.inlineKeyboard([[btn('Batal','withdraw:cancel')]]));return true;}
  if(s.step==='number'){if(!/^[0-9+ -]{6,30}$/.test(text.trim())){await ctx.reply('Nomor tidak valid.');return true;}s.data.account_number=text.trim();s.step='name';await ctx.reply('Masukkan nama pemilik rekening/e-wallet:',Markup.inlineKeyboard([[btn('Batal','withdraw:cancel')]]));return true;}
  if(s.step==='name'){s.data.account_name=text.trim().slice(0,100);s.step='confirm';return ctx.reply(`Periksa data pencairan:\nJenis: ${s.data.payout_type}\nProvider: ${s.data.provider_name}\nNomor: ${s.data.account_number}\nAtas nama: ${s.data.account_name}`,Markup.inlineKeyboard([[btn('Simpan','withdraw:save'),btn('Edit','withdraw:editpending')],[btn('Batal','withdraw:cancel')]]));}
 }
 if(s.flow==='withdraw_add'&&s.step==='pending_edit'){if(s.field==='provider_name')s.data.provider_name=text.trim().slice(0,80);if(s.field==='account_number')s.data.account_number=text.trim();if(s.field==='account_name')s.data.account_name=text.trim().slice(0,100);s.step='confirm';return ctx.reply(`Periksa data pencairan:\nJenis: ${s.data.payout_type}\nProvider: ${s.data.provider_name}\nNomor: ${s.data.account_number}\nAtas nama: ${s.data.account_name}`,Markup.inlineKeyboard([[btn('Simpan','withdraw:save'),btn('Edit','withdraw:editpending')],[btn('Batal','withdraw:cancel')]]));}
 if(s.flow==='withdraw_edit'&&s.accountId){const current=await result(db.from('withdrawal_accounts').select('*').eq('id',s.accountId).eq('telegram_id',ctx.from.id).single());const patch={};if(s.field==='provider_name')patch.provider_name=text.trim().slice(0,80);if(s.field==='account_number'){if(!/^[0-9+ -]{6,30}$/.test(text.trim())){await ctx.reply('Nomor tidak valid.');return true;}patch.account_number=text.trim();}if(s.field==='account_name')patch.account_name=text.trim().slice(0,100);s.pendingPatch=patch;s.step='confirm';const preview={...current,...patch};return ctx.reply(`Periksa perubahan data:\nProvider: ${preview.provider_name}\nNomor: ${preview.account_number}\nAtas nama: ${preview.account_name}`,Markup.inlineKeyboard([[btn('Simpan perubahan','withdraw:saveedit'),btn('Edit lagi','withdraw:editagain')],[btn('Batal','withdraw:cancel')]]));}
 if(s.flow==='withdraw_amount'&&s.accountId){const amount=Number(text.replace(/[^\d]/g,''));if(!Number.isInteger(amount)||amount<50000||amount>100000){await ctx.reply('Nominal withdraw harus Rp50.000–Rp100.000.');return true;}const a=await result(db.from('withdrawal_accounts').select('*').eq('id',s.accountId).eq('telegram_id',ctx.from.id).single());s.flow='withdraw_confirm';s.amount=amount;return ctx.reply(`KONFIRMASI WITHDRAW\nNominal: ${money(amount)}\nFee: Rp7.000\nTotal diterima: ${money(amount-7000)}\nTujuan: ${a.provider_name} · ${a.account_number}\nAtas nama: ${a.account_name}`,Markup.inlineKeyboard([[btn('Ajukan sekarang','withdraw:submit'),btn('Batal','withdraw:cancel')]]));}
 if(s.flow==='admin'&&['group_edit_title','group_edit_description','group_edit_price','group_edit_max'].includes(s.step)){const patch={};if(s.step==='group_edit_title')patch.title=text.trim().slice(0,100);if(s.step==='group_edit_description')patch.description=text.trim().slice(0,1000);if(s.step==='group_edit_price'){const n=Number(text.replace(/[^\d]/g,''));if(!Number.isInteger(n)||n<15000||n>200000){await ctx.reply('Harga harus Rp15.000–Rp200.000.');return true;}patch.price_amount=n;}if(s.step==='group_edit_max'){const n=Number(text);if(!Number.isInteger(n)||n<0||n>1000000){await ctx.reply('Batas anggota tidak valid.');return true;}const current=await result(db.from('vip_group_listings').select('member_count,reserved_count').eq('id',s.listingId).single());patch.max_members=n;patch.status=n>0&&Number(current.member_count||0)+Number(current.reserved_count||0)>=n?'sold':'approved';}const {error}=await db.from('vip_group_listings').update(patch).eq('id',s.listingId);if(error)throw error;sessions.delete(ctx.from.id);await ctx.reply('Pengaturan Group VIP berhasil diperbarui.');return true;}
 if(s.flow==='admin'&&s.step==='group_reject_reason'){const {error}=await db.from('vip_group_listings').update({status:'rejected',admin_reason:text.trim().slice(0,1000),reviewed_by:ctx.from.id,reviewed_at:new Date().toISOString()}).eq('id',s.listingId).eq('status','pending');if(error)throw error;const p=await result(db.from('vip_group_listings').select('seller_id,title').eq('id',s.listingId).single());sessions.delete(ctx.from.id);await ctx.telegram.sendMessage(p.seller_id,`Jual Group VIP tidak berhasil.\nJudul: ${p.title}\nAlasan admin: ${text.trim()}\nSilakan ajukan kembali sesuai ketentuan dan utamakan kejujuran.`).catch(()=>{});await ctx.reply('Pengajuan ditolak.');return true;}
 if(s.flow==='admin'&&s.step==='withdraw_reject_reason'){const r=await result(db.rpc('review_withdrawal',{p_id:s.withdrawalId,p_admin_id:ctx.from.id,p_action:'rejected',p_reason:text.trim().slice(0,1000)}));if(!r?.ok){await ctx.reply('Tidak dapat menolak: '+r?.reason);return true;}const w=await result(db.from('withdrawal_requests').select('telegram_id,gross_amount').eq('id',s.withdrawalId).single());sessions.delete(ctx.from.id);await ctx.telegram.sendMessage(w.telegram_id,`Withdraw ${money(w.gross_amount)} ditolak.\nAlasan: ${text.trim()}\nSaldo dikembalikan.`).catch(()=>{});await ctx.reply('Withdraw ditolak dan saldo dikembalikan.');return true;}
 if(s.flow==='admin'&&s.step==='vip_package_quota'){const n=Number(text);if(!Number.isInteger(n)||n<1||n>1000){await ctx.reply('Kuota harus 1–1000 per hari.');return true;}const {error}=await db.from('vip_packages').update({unlocks_per_day:n}).eq('id',s.packageId);if(error)throw error;sessions.delete(ctx.from.id);await ctx.reply('Kuota paket diperbarui.');return true;}
 if(s.flow==='admin'&&s.step==='vip_package_title'){s.package={title:text.slice(0,80)};s.step='vip_package_duration';await ctx.reply('Masukkan durasi hari:',Markup.inlineKeyboard([[btn('Batal','admin:cancel')]]));return true;}
 if(s.flow==='admin'&&s.step==='vip_package_duration'){const n=Number(text);if(!Number.isInteger(n)||n<1||n>365){await ctx.reply('Durasi harus 1–365 hari.');return true;}s.package.duration_days=n;s.step='vip_package_quota_new';await ctx.reply('Masukkan kuota link per hari:',Markup.inlineKeyboard([[btn('Batal','admin:cancel')]]));return true;}
 if(s.flow==='admin'&&s.step==='vip_package_quota_new'){const n=Number(text);if(!Number.isInteger(n)||n<1||n>1000){await ctx.reply('Kuota harus 1–1000.');return true;}s.package.unlocks_per_day=n;s.step='vip_package_price_new';await ctx.reply('Masukkan harga paket (minimal Rp2.000):',Markup.inlineKeyboard([[btn('Batal','admin:cancel')]]));return true;}
 if(s.flow==='admin'&&s.step==='vip_package_price_new'){const n=Number(text);if(!Number.isInteger(n)||n<2000||n>10000000){await ctx.reply('Harga harus Rp2.000–Rp10.000.000.');return true;}const {error}=await db.from('vip_packages').insert({title:s.package.title,duration_days:s.package.duration_days,unlocks_per_day:s.package.unlocks_per_day,price_amount:n,description:`${s.package.duration_days} hari · ${s.package.unlocks_per_day} link/hari`,is_active:true,sort_order:99});if(error)throw error;sessions.delete(ctx.from.id);await ctx.reply('Paket VIP baru ditambahkan dan ditampilkan di VIP Pass.');return true;}

 return false;}
async function handleMedia(ctx){const s=sessions.get(ctx.from.id);const m=ctx.message;if(s?.flow==='broadcast'&&s.step==='text'&&m.photo){s.photo=m.photo.at(-1).file_id;s.step='broadcast_caption';await ctx.reply('Foto diterima. Kirim caption/teks atau tekan Lewati.',Markup.inlineKeyboard([[btn('Lewati caption','bc:skipcaption')],[btn('Batal','bc:cancel')]]));return true;}if(!s||s.flow!=='create'||s.step!=='content')return false;let item;if(m.photo){if(s.items.filter(x=>x.kind==='photo').length>=5){await ctx.reply('Maksimal 5 foto.');return true;}item={kind:'photo',file_id:m.photo.at(-1).file_id,caption:m.caption||null};}else if(m.video){if(s.items.filter(x=>x.kind==='video').length>=10){await ctx.reply('Maksimal 10 video.');return true;}item={kind:'video',file_id:m.video.file_id,caption:m.caption||null};}else if(m.document){item={kind:'document',file_id:m.document.file_id,caption:m.caption||null};}else return false;s.items.push(item);await ctx.reply(`Media ${s.items.length} diterima, jenis ${item.kind}. Peringatan: file_id media Telegram terikat pada bot ini; simpan backup jika akan migrasi bot.`,Markup.inlineKeyboard([[btn('Batal','create:cancel'),btn('Selesai','create:finish')]]));return true;}
async function finishCreate(ctx){const s=sessions.get(ctx.from.id);if(!s?.items?.length){await ctx.reply('Belum ada konten. Kirim teks atau media terlebih dahulu.');return;}s.step='title';await ctx.reply('Masukkan judul link:');}
async function createLink(ctx){const s=sessions.get(ctx.from.id);const settings=await getSettings().catch(()=>({}));const defaultPrice=Number(settings.direct_unlock_price||3000);const payload={owner_id:ctx.from.id,title:s.title||'Link baru',content:s.items,content_type:s.items.some(x=>x.kind!=='text')?(s.items.some(x=>x.kind==='text')?'media_text':'media'):'text',required_groups:[],required_channels:[],required_socials:[],required_shares:0,direct_unlock_price:defaultPrice,auto_delete_hours:24,auto_delete_media:true};const l=await result(db.from('links').insert(payload).select().single());sessions.set(ctx.from.id,{flow:'create',step:'panel',linkId:l.id});const share=cfg.botUsername?`https://t.me/${cfg.botUsername}?start=link_${l.id}`:`Link ID: ${l.id} (atur BOT_USERNAME untuk membuat link share)`;await ctx.reply(`Sub Unlock berhasil dibuat.\nJudul: ${l.title}\nLink: ${share}\n\nSilakan atur syarat join, password, dan expired.`,Markup.inlineKeyboard([[btn('Pengaturan link','link:settings:'+l.id)],[btn('Kembali ke dashboard','menu:home')]]));}
async function showAccessOptions(ctx,l){
 const rows=[[btn('Lanjutkan dan selesaikan tugas','unlock:tasks:'+l.id)],[btn('Langsung akses · Rp3.000','unlock:pay:'+l.id)],[btn('Kembali','menu:home')]];
 return ctx.reply(`🔐 ${l.title}\n\nPilih cara membuka konten:\n📝 Selesaikan tugas yang diminta pemilik link secara gratis.\n⚡ Langsung akses tanpa tugas dengan pembayaran Rp3.000 melalui QRIS Cashi.`,Markup.inlineKeyboard(rows));
}
async function showDirectUnlockWarning(ctx,l){
 return ctx.reply(`⚠️ PERINGATAN PEMBAYARAN\n\nAnda akan membuka link “${l.title}” tanpa mengerjakan tugas pemilik link.\n\nBiaya akses langsung: Rp3.000. Setelah menekan Lanjut, bot akan membuat transaksi Cashi/QRIS dan mengirim QR pembayaran. Jangan tekan Lanjut jika belum siap membayar. Konten hanya dikirim setelah pembayaran terverifikasi.`,Markup.inlineKeyboard([[btn('Lanjut · Buat QRIS Rp3.000','unlock:confirm:'+l.id)],[btn('Kembali ke tugas','unlock:tasks:'+l.id)]]));
}
async function getTaskProgress(userId,linkId){
 return await result(db.from('link_task_progress').select('*').eq('telegram_id',userId).eq('link_id',linkId).maybeSingle()).catch(()=>null);
}
async function saveTaskProgress(userId,linkId,patch={}){
 const current=await getTaskProgress(userId,linkId);
 const payload={telegram_id:userId,link_id:linkId,password_verified:Boolean(current?.password_verified),social_done:Array.isArray(current?.social_done)?current.social_done:[],updated_at:new Date().toISOString(),...patch};
 const {error}=await db.from('link_task_progress').upsert(payload,{onConflict:'telegram_id,link_id'});if(error)throw error;return payload;
}
async function taskProgressSummary(ctx,l,progress){
 const groups=[...(l.required_groups||[]),...(l.required_channels||[])];
 const socials=l.required_socials||[];const socialDone=Array.isArray(progress?.social_done)?progress.social_done:[];
 const shareCount=Number((await db.from('link_share_clicks').select('*',{count:'exact',head:true}).eq('link_id',l.id).eq('sharer_id',ctx.from.id)).count||0);
 const passwordNeeded=Boolean(l.password_hash);const passwordDone=!passwordNeeded||Boolean(progress?.password_verified);
 const shareNeeded=Number(l.required_shares||0);const shareDone=shareNeeded===0||shareCount>=shareNeeded;
 const total=groups.length+(passwordNeeded?1:0)+socials.length+(shareNeeded?1:0);
 const done=groups.length+(passwordDone&&passwordNeeded?1:0)+socialDone.length+(shareDone&&shareNeeded?1:0);
 return {done,total,shareCount,shareNeeded,socialDone};
}
async function continueTaskUnlock(ctx,l,options={}){
 if(!await checkLinkRequirements(ctx,l))return;
 let progress=await getTaskProgress(ctx.from.id,l.id);
 if(options.passwordVerified){progress=await saveTaskProgress(ctx.from.id,l.id,{password_verified:true});}
 if(l.password_hash&&!progress?.password_verified){sessions.set(ctx.from.id,{flow:'link_password',linkId:l.id});return ctx.reply('🔑 Link ini memakai password. Masukkan password untuk melanjutkan, atau pilih Langsung akses tanpa tugas dengan membayar Rp3.000.',Markup.inlineKeyboard([[btn('⚡ Langsung akses · Rp3.000','unlock:pay:'+l.id)],[btn('Kembali','menu:home')]]));}
 if((l.required_socials||[]).length)return showSocialUnlock(ctx,l);
 if(Number(l.required_shares||0)>0)return showShareTask(ctx,l);
 return completeTaskUnlock(ctx,l);
}
async function completeTaskUnlock(ctx,l){
 const {error}=await db.from('link_access_grants').upsert({telegram_id:ctx.from.id,link_id:l.id,unlock_method:'tasks',paid_amount:0},{onConflict:'telegram_id,link_id',ignoreDuplicates:true});
 if(error)throw error;
 await db.from('link_task_progress').delete().eq('telegram_id',ctx.from.id).eq('link_id',l.id);
 return deliverLink(ctx,l);
}
async function showShareTask(ctx,l){
 const {count,error}=await db.from('link_share_clicks').select('*',{count:'exact',head:true}).eq('link_id',l.id).eq('sharer_id',ctx.from.id);
 if(error)throw error;
 const done=Number(count||0),need=Number(l.required_shares||0);
 if(done>=need)return completeTaskUnlock(ctx,l);
 if(!cfg.botUsername)return ctx.reply('BOT_USERNAME belum diatur di Railway. Hubungi admin agar tugas share dapat digunakan.');
 const progress=await getTaskProgress(ctx.from.id,l.id);const summary=await taskProgressSummary(ctx,l,progress);
 const shareUrl=`https://t.me/${cfg.botUsername}?start=share_${l.id}_${ctx.from.id}`;
 return ctx.reply(`📤 TUGAS SHARE\n\nProgres seluruh tugas: ${summary.done}/${summary.total}\nProgres share: ${done}/${need} orang\n\nBagikan tautan berikut. Seseorang dihitung setelah membuka bot melalui tautan dan menekan Start.`,Markup.inlineKeyboard([[Markup.button.url('📨 Bagikan link',`https://t.me/share/url?url=${encodeURIComponent(shareUrl)}&text=${encodeURIComponent('Buka link ini melalui bot Telegram')}`)],[btn('🔄 Periksa progres','unlock:sharecheck:'+l.id)],[btn('⚡ Langsung akses · Rp3.000','unlock:pay:'+l.id)],[btn('Kembali','menu:home')]]));
}
async function openLink(ctx,id){
 const l=await result(db.from('links').select('*').eq('id',id).eq('is_active',true).maybeSingle());
 if(!l)return ctx.reply('Link tidak ditemukan atau sudah dihapus.');
 if(l.expires_at&&new Date(l.expires_at)<new Date())return ctx.reply('Link ini sudah expired.');
 if(Number(l.owner_id)===Number(ctx.from.id))return deliverLink(ctx,l);

 const m=await getMember(ctx.from.id);
 const vip=Boolean(m?.vip_until&&new Date(m.vip_until)>new Date()&&m.status==='vip');
 let existing=await result(db.from('link_access_grants').select('id,unlock_method').eq('telegram_id',ctx.from.id).eq('link_id',l.id).maybeSingle()).catch(()=>null);

 // VIP grant tidak boleh tetap berlaku setelah masa VIP berakhir.
 if(existing&&existing.unlock_method==='vip'&&!vip){
   await db.from('link_access_grants').delete().eq('id',existing.id);
   existing=null;
 }

 // Akses yang sudah sah melalui tugas atau pembayaran tetap dapat digunakan.
 if(existing&&(['tasks','wallet','cashi'].includes(String(existing.unlock_method||'').toLowerCase())||(existing.unlock_method==='vip'&&vip))){
   return deliverLink(ctx,l);
 }

 // VIP aktif melewati seluruh tugas, tetapi setiap link tetap memakai satu kuota VIP.
 if(vip){
   const quota=await result(db.rpc('consume_vip_unlock',{p_telegram_id:ctx.from.id,p_link_id:l.id}));
   if(quota?.ok){
     if(!quota.already_unlocked)await ctx.reply(`👑 VIP PASS aktif. Link berhasil dibuka tanpa tugas.\nSisa kuota: ${quota.remaining}/${quota.total}`);
     return deliverLink(ctx,l);
   }
   if(quota?.reason==='quota_empty'){
     return ctx.reply('⛔ Kuota VIP Pass Anda sudah habis. Bot tidak akan mengalihkan Anda ke kuota gratis. Silakan tambah kuota atau perpanjang VIP Pass.',Markup.inlineKeyboard([[btn('Tambah / Perpanjang VIP Pass','menu:vip_pass')],[btn('Kembali','menu:home')]]));
   }
   return ctx.reply('Kuota VIP belum dapat diverifikasi. Konten tidak dikirim agar kuota tidak terpakai secara keliru. Silakan coba kembali beberapa saat lagi.');
 }

 // Pengguna non-VIP wajib menyelesaikan seluruh tugas pemilik link.
 // Tidak ada klaim kuota gratis harian otomatis sebelum tugas selesai.
 return continueTaskUnlock(ctx,l);
}

async function startDirectPayment(ctx,l,method){
 const price=3000;
 if(method==='wallet'){
   const orderId=`WAL-${ctx.from.id}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
   const paid=await result(db.rpc('wallet_unlock_link',{p_telegram_id:ctx.from.id,p_link_id:l.id,p_amount:price,p_order_id:orderId}));
   if(paid?.already_unlocked){await ctx.reply('Link ini sudah pernah Anda buka.');return deliverLink(ctx,l);}if(!paid?.ok){if(paid?.reason==='insufficient_balance')return ctx.reply(`Saldo tidak cukup. Saldo Anda Rp${Number(paid.balance||0).toLocaleString('id-ID')}, sedangkan harga Rp${price.toLocaleString('id-ID')}.`);return ctx.reply('Pembayaran saldo gagal: '+(paid?.reason||'silakan coba lagi.'));}
   await ctx.reply(`✅ Pembayaran saldo berhasil. Saldo tersisa Rp${Number(paid.balance||0).toLocaleString('id-ID')}.`);
   return deliverLink(ctx,l);
 }
 const granted=await result(db.from('link_access_grants').select('id').eq('telegram_id',ctx.from.id).eq('link_id',l.id).maybeSingle());if(granted){await ctx.reply('Link ini sudah pernah Anda buka.');return deliverLink(ctx,l);}
 const orderId=`UNL-${ctx.from.id}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
 const order=await result(db.from('unlock_orders').insert({order_id:orderId,telegram_id:ctx.from.id,owner_id:l.owner_id,link_id:l.id,amount:price,payment_method:'cashi',status:'pending'}).select().single());
 try{
   const gateway=await cashi.createOrder({amount:price,orderId,channel:cfg.cashiChannel||undefined});
   const stored={...gateway};delete stored.qrUrl;
   await result(db.from('unlock_orders').update({provider_reference:String(gateway.orderId||orderId),provider_payload:stored}).eq('id',order.id));
   let hasQr=false;
   if(typeof gateway.qrUrl==='string'&&gateway.qrUrl.startsWith('data:image/')){await ctx.replyWithPhoto({source:Buffer.from(gateway.qrUrl.split(',')[1],'base64')},{caption:`⚡ Pembayaran langsung\nLink: ${l.title}\nNominal: Rp${Number(gateway.amount||price).toLocaleString('id-ID')}\nOrder: ${orderId}`});hasQr=true;}
   if(gateway.checkout_url)await ctx.reply('Buka halaman pembayaran Cashi:',Markup.inlineKeyboard([[Markup.button.url('💳 Bayar QRIS',gateway.checkout_url)]]));
   if(!hasQr&&!gateway.checkout_url)await ctx.reply('QR/tautan pembayaran tidak tersedia. Order: '+orderId);
   return ctx.reply('Setelah pembayaran berhasil, tekan Cek Pembayaran. Konten juga akan dikirim otomatis setelah webhook Cashi terverifikasi.',Markup.inlineKeyboard([[btn('Cek Pembayaran','pay:check:'+orderId)],[btn('Kembali','menu:home')]]));
 }catch(e){await db.from('unlock_orders').update({status:'failed',provider_payload:{error:e.message}}).eq('id',order.id);console.error('Direct unlock Cashi failed',e);return ctx.reply('Gagal membuat pembayaran Cashi. Silakan coba lagi.');}
}
function linkContentLabel(type){
 const value=String(type||'').toLowerCase();
 if(value==='media_text'||value==='media+text'||value==='text_media')return 'Media/Teks';
 if(value==='media'||value==='photo'||value==='video'||value==='document')return 'Media';
 return 'Teks';
}
function escapeHtml(value){
 return String(value??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
async function getPublicBotUsername(ctx){
 const username=ctx.botInfo?.username||cfg.botUsername||(await ctx.telegram.getMe()).username;
 if(!username)throw new Error('BOT_USERNAME belum tersedia. Isi BOT_USERNAME di environment Railway.');
 return String(username).replace(/^@/,'');
}
async function linkListMessage(ctx,items,start,kind,currentPage,hasNext){
 const username=await getPublicBotUsername(ctx);
 // Tampilkan daftar sebagai teks bernomor; hanya judul yang menjadi hyperlink.
 const lines=items.map((l,i)=>{
  const number=start+i+1;
  const title=`<a href="https://t.me/${username}?start=link_${encodeURIComponent(l.id)}">${escapeHtml(l.title||'Tanpa judul')}</a>`;
  if(kind==='top')return `${number}. ${title}  <i>👁 ${Number(l.view_count||0).toLocaleString('id-ID')} views</i>`;
  return `${number}. ${title}`;
 });
 const rows=[];
 if(hasNext)rows.push([btn('➡️ Halaman berikutnya',`${kind}:page:${currentPage+1}`)]);
 if(currentPage>0)rows.push([btn('⬅️ Halaman sebelumnya',`${kind}:page:${currentPage-1}`)]);
 rows.push([btn('Kembali','menu:home')]);
 const heading=kind==='links'?'🔗 ALL LINK':'🏆 TOP 10 LINK';
 const description=kind==='links'?'Daftar semua link publik':'Diurutkan berdasarkan jumlah views';
 const message=`<b>${heading}</b>\n<i>${description}</i>\n\n${lines.join('\n')||'Belum ada link.'}\n\n<i>Tekan judul link untuk membuka.</i>`;
 return ctx.reply(message,{parse_mode:'HTML',...Markup.inlineKeyboard(rows)});
}
async function showPublicLinks(ctx,page=0){
 const pageSize=15,currentPage=Math.max(0,Number(page)||0),start=currentPage*pageSize;
 const {data,error}=await db.from('links').select('id,title,content_type').eq('is_active',true).order('created_at',{ascending:false}).range(start,start+pageSize);
 if(error)throw error;
 const items=(data||[]).slice(0,pageSize);
 return linkListMessage(ctx,items,start,'links',currentPage,(data||[]).length>pageSize);
}
async function showTopLinks(ctx,page=0){
 const pageSize=10,currentPage=Math.max(0,Number(page)||0),start=currentPage*pageSize;
 const {data,error}=await db.from('links').select('id,title,content_type,view_count').eq('is_active',true).order('view_count',{ascending:false}).order('created_at',{ascending:false}).range(start,start+pageSize);
 if(error)throw error;
 const items=(data||[]).slice(0,pageSize);
 return linkListMessage(ctx,items,start,'top',currentPage,(data||[]).length>pageSize);
}
async function showUserLinks(ctx,page){const start=page*15;const {data,error}=await db.from('links').select('id,title,content_type').eq('owner_id',ctx.from.id).order('created_at',{ascending:false}).range(start,start+15);if(error)throw error;const rows=(data||[]).slice(0,15).map(l=>[btn(`${l.title} · ${l.content_type}`,'myLink:'+l.id)]);if((data||[]).length>15)rows.push([btn('➕ Berikutnya','mylinks:page:'+(page+1))]);if(page>0)rows.push([btn('⬅️ Sebelumnya','mylinks:page:'+(page-1))]);rows.push([btn('Kembali','menu:profile')]);return ctx.reply('Link Anda (halaman '+(page+1)+'):',Markup.inlineKeyboard(rows.length?rows:[[btn('Belum ada link','menu:home')]]));}
async function showSocialUnlock(ctx,l){
 const socials=l.required_socials||[];const progress=await getTaskProgress(ctx.from.id,l.id);const done=Array.isArray(progress?.social_done)?progress.social_done:[];
 const summary=await taskProgressSummary(ctx,l,progress);const rows=[];
 socials.forEach((item,index)=>{const complete=done.includes(index);rows.push([btn(`${complete?'Selesai':'Buka'} · ${item.name}`,complete?'social:noop':`social:open:${l.id}:${index}`)]);});
 rows.push([btn('⚡ Langsung akses · Rp3.000','unlock:pay:'+l.id)]);
 rows.push([btn('Kembali','menu:home')]);
 return ctx.reply(`🔓 SUB UNLOCK SOSIAL MEDIA\n\nProgres tugas: ${summary.done}/${summary.total}\nPilih setiap tautan satu per satu. Setelah membuka tautan dan kembali ke Telegram, tekan tombol “Saya sudah kembali” pada pesan tautan tersebut.\n\n⚠️ Bot tidak dapat memastikan apakah Anda benar-benar subscribe/follow di platform luar.`,Markup.inlineKeyboard(rows));
}

async function deliverLink(ctx,l){
 const settings=await getSettings().catch(()=>({}));const wm=String(settings.watermark_text||'').trim();const wmUrl=String(settings.watermark_url||'').trim();
 const esc=(v)=>String(v||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
 const watermark=wm?(wmUrl?`\n\n💧 <a href="${esc(wmUrl)}">${esc(wm)}</a>`:`\n\n💧 ${esc(wm)}`):'';
 const deleteAt=new Date(Date.now()+Math.min(24,Math.max(1,Number(l.auto_delete_hours||24)))*3600000).toISOString();
 for(const item of l.content||[]){let sent=null;
  if(item.kind==='text')sent=await ctx.reply(`${esc(item.text)}${watermark}`,{parse_mode:'HTML',disable_web_page_preview:true});
  else if(item.kind==='photo')sent=await ctx.replyWithPhoto(item.file_id,{caption:`${esc(item.caption||'')}${watermark}`,parse_mode:'HTML'});
  else if(item.kind==='video')sent=await ctx.replyWithVideo(item.file_id,{caption:`${esc(item.caption||'')}${watermark}`,parse_mode:'HTML'});
  else if(item.kind==='document')sent=await ctx.replyWithDocument(item.file_id,{caption:`${esc(item.caption||'')}${watermark}`,parse_mode:'HTML'});
  if(sent){const {error}=await db.from('scheduled_message_deletions').insert({chat_id:ctx.chat.id,message_id:sent.message_id,delete_at:deleteAt,deletion_kind:'link_content'});if(error)console.error('schedule content deletion failed',error.message);}
 }
 await db.from('links').update({view_count:Number(l.view_count||0)+1}).eq('id',l.id);
}

async function checkLinkRequirements(ctx,l){
 const required=[...(l.required_groups||[]),...(l.required_channels||[])];const missing=[];
 for(const chat of required){try{const cm=await ctx.telegram.getChatMember(chat,ctx.from.id);if(!['creator','administrator','member'].includes(cm.status)&&!(cm.status==='restricted'&&cm.is_member))missing.push(chat);}catch{missing.push(chat);}}
 if(!missing.length)return true;
 const rows=missing.filter(x=>String(x).startsWith('@')).map(x=>[Markup.button.url('➕ Join '+x,'https://t.me/'+String(x).replace(/^@/,''))]);
 rows.push([btn('Saya sudah join · Cek lagi','link:check:'+l.id)]);
 rows.push([btn('⚡ Langsung akses · Rp3.000','unlock:pay:'+l.id)]);
 const done=required.length-missing.length;const details=required.map(chat=>`${missing.includes(chat)?'⬜':'✅'} ${chat}`).join('\n');
 await ctx.reply(`📊 PROGRES JOIN TELEGRAM: ${done}/${required.length}\n\n${details}\n\nJoin semua grup/channel di atas, lalu tekan Cek lagi. Bot harus menjadi admin agar status keanggotaan dapat diperiksa. Atau pilih Langsung akses tanpa tugas dengan pembayaran Rp3.000.`,Markup.inlineKeyboard(rows));return false;
}
async function adminMember(ctx,id){const m=await getMember(id);if(!m){await ctx.reply('Member tidak ditemukan.');return;}await ctx.reply(`Member: ${m.first_name} ${m.last_name||''}\nUsername: ${m.username?'@'+m.username:'-'}\nID: ${m.telegram_id}\nStatus: ${m.is_banned?'Banned':m.vip_until&&new Date(m.vip_until)>new Date()?'VIP':'Regular'}\nLink: ${m.link_count||0}`,Markup.inlineKeyboard([[btn('Regular','admin:setregular:'+id),btn('Jadikan VIP','admin:setvip:'+id)],[btn(m.is_banned?'Unban':'Blokir',`admin:${m.is_banned?'unban':'ban'}:${id}`)],[btn('Lihat link','admin:memberlinks:'+id)]]));}
async function broadcastReview(ctx){const s=sessions.get(ctx.from.id);if(!s){await ctx.reply('Sesi broadcast tidak ditemukan.');return;}const txt=s.text||'';if(s.photo){await ctx.replyWithPhoto(s.photo,{caption:s.caption||txt});}else await ctx.reply(txt||'(Broadcast tanpa teks)');
 await ctx.reply('Review broadcast. Konfirmasi pengiriman?',Markup.inlineKeyboard([[btn('Kirim sekarang','bc:send'),btn('Batal','bc:cancel')]]));}
async function broadcastSend(ctx){const s=sessions.get(ctx.from.id);if(!s||!s.target){await ctx.reply('Pilih target dahulu.');return;}let targets=[];if(s.target==='users'||s.target==='all'){const {data}=await db.from('members').select('telegram_id').eq('is_banned',false);targets=(data||[]).map(x=>({type:'user',id:x.telegram_id}));}if(s.target==='chats'||s.target==='all'){const {data}=await db.from('broadcast_chats').select('chat_id,chat_type');targets=targets.concat((data||[]).map(x=>({type:'chat',id:x.chat_id})));}let sent=0,failed=0;await ctx.reply(`Broadcast dimulai: ${targets.length} tujuan. Jeda 5 detik per tujuan.`);for(const t of targets){try{if(s.photo)await ctx.telegram.sendPhoto(t.id,s.photo,{caption:s.caption||s.text||''});else await ctx.telegram.sendMessage(t.id,s.text||'');sent++;}catch(e){failed++;console.error('broadcast failed',t.id,e.response?.description||e.message);if(e.response?.error_code===429){const wait=e.response.parameters?.retry_after||10;await new Promise(r=>setTimeout(r,(wait+1)*1000));}}await new Promise(r=>setTimeout(r,5000));}await db.from('broadcast_logs').insert({admin_id:ctx.from.id,target:s.target,total:targets.length,sent,failed,message_text:s.text||s.caption||null});sessions.delete(ctx.from.id);await ctx.reply(`Broadcast selesai.\nTarget: ${targets.length}\nBerhasil: ${sent}\nGagal: ${failed}`);}
async function startVipPackages(ctx){
 const {data,error}=await db.from('vip_packages').select('id,title,duration_days,unlocks_per_day,price_amount,description').eq('is_active',true).order('sort_order');
 if(error) throw error;
 const rows=(data||[]).map(p=>[btn(`${p.title} · ${p.duration_days*Number(p.unlocks_per_day||10)} total (${Number(p.unlocks_per_day||10)}/hari) · ${p.duration_days} hari · Rp${Number(p.price_amount).toLocaleString('id-ID')}`,'vip:buy:'+p.id)]);
 rows.push([btn('Kembali','menu:home')]);
 await ctx.reply('👑 VIP PASS adalah keanggotaan untuk membuka link global tanpa mengerjakan tugas, termasuk link yang memakai password atau syarat sosial. Kuota total = kuota per hari × durasi paket (contoh 3 hari × 10 = 30 link). Kuota bisa dipakai kapan saja selama VIP aktif; sisa kuota hangus saat VIP berakhir. Pilih paket:',Markup.inlineKeyboard(rows));
}
async function startVipProducts(ctx){
 const {data,error}=await db.from('vip_products').select('id,title,description,price_amount,member_count').eq('is_active',true).order('created_at',{ascending:false});if(error)throw error;
 const rows=(data||[]).map(p=>[btn(`${p.title} · Rp${Number(p.price_amount).toLocaleString('id-ID')} · ${p.member_count?'Member '+p.member_count:'New'}`,'vip:product:'+p.id)]);rows.push([btn('VIP Pass (akses bot)','menu:vip_pass')],[btn('Kembali','menu:home')]);
 await ctx.reply('👥 GROUP VIP adalah produk terpisah untuk mendapatkan tautan undangan grup/channel yang dijual admin. Ini bukan VIP Pass.\n\n👑 VIP Pass adalah status premium untuk membuka All Link menggunakan kuota total sesuai durasi paket.\n\nPilih produk Group VIP:',Markup.inlineKeyboard(rows));
}
async function createVipProductPayment(ctx,productId){
 const p=await result(db.from('vip_products').select('*').eq('id',productId).eq('is_active',true).single());
 const orderId=`PROD-${ctx.from.id}-${Date.now()}`;
 const payment=await result(db.from('payments').insert({telegram_id:ctx.from.id,product_type:'vip_product',product_id:p.id,provider:'cashi',order_id:orderId,base_amount:p.price_amount,total_amount:p.price_amount,status:'pending'}).select().single());
 try{const gateway=await cashi.createOrder({amount:p.price_amount,orderId,channel:cfg.cashiChannel||undefined});const fee=Number(gateway.fee||0);const feeAmount=fee>0&&fee<100?Math.round(Number(p.price_amount)*fee/100):Math.max(0,Math.round(fee));const storedGateway={...gateway};delete storedGateway.qrUrl;await result(db.from('payments').update({fee_amount:feeAmount,total_amount:Number(gateway.amount||p.price_amount)+feeAmount,provider_reference:String(gateway.orderId||orderId),provider_payload:storedGateway}).eq('id',payment.id));
  let sent=false;if(typeof gateway.qrUrl==='string'&&gateway.qrUrl.startsWith('data:image/')){await ctx.replyWithPhoto({source:Buffer.from(gateway.qrUrl.split(',')[1],'base64')},{caption:`${p.title}\nNominal: Rp${Number(gateway.amount||p.price_amount).toLocaleString('id-ID')}\nOrder: ${orderId}`});sent=true;}if(gateway.checkout_url)await ctx.reply('Buka halaman pembayaran:',Markup.inlineKeyboard([[Markup.button.url('Bayar QRIS',gateway.checkout_url)]]));if(!sent&&!gateway.checkout_url)await ctx.reply('QR tidak tersedia dari Cashi. Order: '+orderId);await ctx.reply('Setelah pembayaran berhasil, akses produk akan dikirim otomatis.',Markup.inlineKeyboard([[btn('Cek Pembayaran','pay:check:'+orderId)]]));
 }catch(e){await db.from('payments').update({status:'failed',provider_payload:{error:e.message}}).eq('id',payment.id);console.error('Cashi product payment failed',e);await ctx.reply('Gagal membuat pembayaran. Silakan coba lagi.');}
}
async function createVipPayment(ctx,packageId){
 const pkg=await result(db.from('vip_packages').select('*').eq('id',packageId).eq('is_active',true).single());
 const orderId=`VIP-${ctx.from.id}-${Date.now()}`;
 const payment=await result(db.from('payments').insert({telegram_id:ctx.from.id,product_type:'vip_package',product_id:pkg.id,provider:'cashi',order_id:orderId,base_amount:pkg.price_amount,total_amount:pkg.price_amount,status:'pending'}).select().single());
 try{
  const gateway=await cashi.createOrder({amount:pkg.price_amount,orderId,channel:cfg.cashiChannel||undefined});
  const fee=Number(gateway.fee||0);const feeAmount=fee>0&&fee<100?Math.round(Number(pkg.price_amount)*fee/100):Math.max(0,Math.round(fee));
  const storedGateway={...gateway};delete storedGateway.qrUrl;await result(db.from('payments').update({fee_amount:feeAmount,total_amount:Number(gateway.amount||pkg.price_amount)+feeAmount,provider_reference:String(gateway.orderId||orderId),provider_payload:storedGateway,expires_at:gateway.expires_at&&gateway.expires_at!=='0'?gateway.expires_at:null}).eq('id',payment.id));
  let sent=false;
  if(typeof gateway.qrUrl==='string'&&gateway.qrUrl.startsWith('data:image/')){const b64=gateway.qrUrl.split(',')[1];await ctx.replyWithPhoto({source:Buffer.from(b64,'base64')},{caption:`Pembayaran ${pkg.title}\nNominal dari Cashi: Rp${Number(gateway.amount||pkg.price_amount).toLocaleString('id-ID')}\nOrder: ${orderId}\nScan QRIS, lalu tekan Cek Pembayaran.`});sent=true;}
  if(gateway.checkout_url) await ctx.reply('Buka halaman pembayaran Cashi:',Markup.inlineKeyboard([[Markup.button.url('Bayar QRIS',gateway.checkout_url)]]));
  if(!sent&&!gateway.checkout_url) await ctx.reply('QR tidak tersedia dari respons Cashi. Hubungi admin dengan order: '+orderId);
  await ctx.reply('Setelah membayar, bot akan memeriksa status secara otomatis. Kamu juga bisa menekan Cek Pembayaran.',Markup.inlineKeyboard([[btn('Cek Pembayaran','pay:check:'+orderId)],[btn('Kembali','menu:vip')]]));
 }catch(e){await db.from('payments').update({status:'failed',provider_payload:{error:e.message}}).eq('id',payment.id);console.error('Cashi create order failed',e);await ctx.reply('Gagal membuat pembayaran Cashi. Silakan coba lagi nanti.');}
}
async function settleVipPayment(orderId,providerData,ctx){
 const payment=await result(db.from('payments').select('*').eq('order_id',orderId).maybeSingle());
 if(!payment||payment.status==='paid')return {ok:payment?.status==='paid',already:true};
 if(!['vip_package','vip_product','vip_group'].includes(payment.product_type))return {ok:false};
 const remoteOrder=providerData.order_id||providerData.orderId;if(remoteOrder&&String(remoteOrder)!==String(orderId))return {ok:false,mismatch:true};
 // Cashi may expose the gross buyer payment or the net amount after its fee.
 const amountFields=['amount','total_amount','paid_amount','gross_amount','received_amount','net_amount'];
 const amountField=amountFields.find(key=>providerData?.[key]!==undefined&&providerData?.[key]!==null&&providerData?.[key]!=='');
 const amount=amountField?Number(providerData[amountField]):NaN;
 const lower=Number(payment.base_amount);
 const feeTolerance=Math.ceil(lower*0.007)+2;
 const minAccepted=lower-feeTolerance;
 const maxAccepted=lower+feeTolerance;
 if(!Number.isFinite(amount)||amount<minAccepted||amount>maxAccepted){
   await logEvent(payment.telegram_id,'payment_amount_mismatch',{order_id:orderId,expected_min:minAccepted,expected_max:maxAccepted,base_amount:lower,received:amountField?providerData[amountField]:null,amount_field:amountField||null});
   return {ok:false,mismatch:true};
 }
 const {data,error}=await db.rpc('settle_cashi_payment',{p_order_id:String(orderId),p_amount:Math.round(amount),p_provider_payload:providerData});
 if(error)throw error;
 return data||{ok:false};
}
async function settleUnlockPayment(orderId,providerData){
 const order=await result(db.from('unlock_orders').select('*').eq('order_id',orderId).maybeSingle());
 if(!order)return {ok:false,not_found:true};
 if(order.status==='paid')return {ok:true,already:true,telegram_id:order.telegram_id,link_id:order.link_id};
 // Cashi's status response can expose the paid value under different field names.
 // Prefer the actual paid/gross value when present; support net settlement values too.
 const remoteOrder=providerData?.order_id||providerData?.orderId||providerData?.data?.order_id||providerData?.data?.orderId;
 if(remoteOrder&&String(remoteOrder)!==String(orderId))return {ok:false,mismatch:true};
 const source=providerData?.data&&typeof providerData.data==='object'?{...providerData,...providerData.data}:providerData;
 const amountFields=['amount','total_amount','paid_amount','gross_amount','received_amount','net_amount'];
 const amountField=amountFields.find(key=>source?.[key]!==undefined&&source?.[key]!==null&&source?.[key]!=='');
 const amount=amountField?Number(source[amountField]):NaN;
 const base=Number(order.amount);
 const tolerance=Math.ceil(base*0.007)+2;
 if(!Number.isFinite(amount)||!Number.isFinite(base)||amount<base-tolerance||amount>base+tolerance){
   await logEvent(order.telegram_id,'unlock_payment_amount_mismatch',{
     order_id:orderId,expected_min:base-tolerance,expected_max:base+tolerance,
     received:amountField?source[amountField]:null,amount_field:amountField||null
   });
   return {ok:false,mismatch:true};
 }
 const {data,error}=await db.rpc('settle_unlock_cashi',{
   p_order_id:String(orderId),p_amount:Math.round(amount),p_provider_payload:providerData
 });
 if(error)throw error;
 return {...(data||{ok:false}),telegram_id:order.telegram_id,link_id:order.link_id};
}



function money(n){return 'Rp'+Number(n||0).toLocaleString('id-ID');}
async function showVipMarket(ctx){
 return ctx.reply('👥 MARKETPLACE GROUP VIP\n\nPilih apakah Anda ingin membeli akses grup atau menjual grup milik Anda.',Markup.inlineKeyboard([
  [btn('Beli Group VIP','market:buy'),btn('Jual Group VIP','market:sell')],
  [btn('Kembali ke dashboard','menu:home')]
 ]));
}
async function showVipListings(ctx,page=0){
 // Hanya listing yang sudah disetujui admin yang boleh tampil di katalog publik.
 const {data,error}=await db.from('vip_group_listings')
  .select('id,title,description,price_amount,max_members,member_count,reserved_count,status,group_chat_id')
  .eq('status','approved').order('created_at',{ascending:false});
 if(error)throw error;
 const available=(data||[]).filter(p=>{
  const max=Number(p.max_members||0);
  const occupied=Number(p.member_count||0)+Number(p.reserved_count||0);
  return p.status==='approved'&&(max<=0||occupied<max);
 });
 if(!available.length)return ctx.reply('👑 MARKETPLACE GROUP & CHANNEL VIP\n\nSaat ini belum ada Group/Channel VIP yang disetujui admin dan tersedia untuk dibeli.',Markup.inlineKeyboard([[btn('Kembali ke dashboard','menu:home')]]));
 const pageSize=8,totalPages=Math.ceil(available.length/pageSize);
 const currentPage=Math.min(Math.max(0,Number(page)||0),totalPages-1);
 const items=available.slice(currentPage*pageSize,(currentPage+1)*pageSize);
 const rows=items.map(p=>{
  const max=Number(p.max_members||0),members=Number(p.member_count||0),reserved=Number(p.reserved_count||0);
  const capacity=max>0?`${members+reserved}/${max}`:`${members+reserved}/∞`;
  return [btn(`${p.title} · ${money(p.price_amount)} · ${capacity}`,'market:item:'+p.id)];
 });
 if(totalPages>1){
  const nav=[];
  if(currentPage>0)nav.push(btn('Sebelumnya','market:page:'+(currentPage-1)));
  nav.push(btn(`${currentPage+1}/${totalPages}`,'market:page:'+currentPage));
  if(currentPage<totalPages-1)nav.push(btn('Berikutnya','market:page:'+(currentPage+1)));
  rows.push(nav);
 }
 rows.push([btn('Kembali ke dashboard','menu:home')]);
 return ctx.reply(`👑 MARKETPLACE GROUP & CHANNEL VIP\n\nTersedia ${available.length} produk yang sudah disetujui admin.\nPilih produk untuk melihat detail dan membeli.\n\nHalaman ${currentPage+1}/${totalPages}`,Markup.inlineKeyboard(rows));
}
async function showVipListing(ctx,id){
 const p=await result(db.from('vip_group_listings').select('*').eq('id',id).maybeSingle());
 if(!p)return ctx.reply('Grup VIP tidak ditemukan.');
 const full=p.status==='sold'||(p.max_members>0&&Number(p.member_count)+Number(p.reserved_count||0)>=Number(p.max_members));
 if(p.status!=='approved'&&!full)return ctx.reply('Grup VIP belum tersedia.');

 if(full)return ctx.reply('⛔ Group VIP sudah penuh.',Markup.inlineKeyboard([[btn('Kembali','market:buy')]]));
 return ctx.reply(`👥 ${p.title}\n\n${p.description||'Tidak ada keterangan.'}\n\n👤 Anggota bergabung: ${p.member_count}/${p.max_members||'Tidak dibatasi'}\n⏳ Slot menunggu bergabung: ${p.reserved_count||0}\n💳 Harga: ${money(p.price_amount)}\n\nTekan beli untuk membuat QR pembayaran Cashi.`,Markup.inlineKeyboard([[btn('Beli Group VIP','market:purchase:'+p.id)],[btn('Kembali','market:buy')]]));
}
async function createVipGroupPayment(ctx,id){
 const p=await result(db.from('vip_group_listings').select('*').eq('id',id).maybeSingle());
 if(!p||p.status!=='approved')return ctx.reply('Group VIP tidak tersedia atau sudah penuh.');
 const prior=await db.from('payments').select('id').eq('telegram_id',ctx.from.id).eq('product_type','vip_group').eq('product_id',id).eq('status','paid').maybeSingle();if(prior.data)return ctx.reply('Anda sudah membeli grup ini. Periksa pesan akses yang pernah dikirim.');
 if(p.max_members>0&&Number(p.member_count)+Number(p.reserved_count||0)>=Number(p.max_members))return ctx.reply('⛔ Group VIP sudah penuh dan tidak bisa dibeli.');
 if(Number(p.seller_id)===Number(ctx.from.id))return ctx.reply('Anda tidak dapat membeli grup yang Anda jual sendiri.');
 const orderId=`VGR-${ctx.from.id}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
 const payment=await result(db.from('payments').insert({telegram_id:ctx.from.id,product_type:'vip_group',product_id:p.id,provider:'cashi',order_id:orderId,base_amount:p.price_amount,total_amount:p.price_amount,status:'pending'}).select().single());
 try{
  const gateway=await cashi.createOrder({amount:p.price_amount,orderId,channel:cfg.cashiChannel||undefined});
  const safe={...gateway};delete safe.qrUrl;
  const gatewayFee=Number(gateway.fee||0);
  const feeAmount=gatewayFee>0&&gatewayFee<100?Math.round(Number(p.price_amount)*gatewayFee/100):Math.max(0,Math.round(gatewayFee));
  await result(db.from('payments').update({fee_amount:feeAmount,total_amount:Number(gateway.amount||p.price_amount),provider_reference:String(gateway.orderId||orderId),provider_payload:safe,expires_at:gateway.expires_at&&gateway.expires_at!=='0'?gateway.expires_at:null}).eq('id',payment.id));
  let hasQr=false;
  if(typeof gateway.qrUrl==='string'&&gateway.qrUrl.startsWith('data:image/')){await ctx.replyWithPhoto({source:Buffer.from(gateway.qrUrl.split(',')[1],'base64')},{caption:`Pembelian ${p.title}\nHarga: ${money(p.price_amount)}\nOrder: ${orderId}\nScan QRIS untuk membayar.`});hasQr=true;}
  if(gateway.checkout_url)await ctx.reply('Buka halaman pembayaran Cashi:',Markup.inlineKeyboard([[Markup.button.url('💳 Bayar QRIS',gateway.checkout_url)]]));
  if(!hasQr&&!gateway.checkout_url)await ctx.reply('QR Cashi tidak tersedia. Hubungi admin dengan Order ID: '+orderId);
  return ctx.reply('Setelah membayar, tekan Cek Pembayaran. Setelah pembayaran berhasil, link undangan grup akan dikirimkan.',Markup.inlineKeyboard([[btn('Cek Pembayaran','pay:check:'+orderId)],[btn('Batal pembayaran','pay:cancel:'+orderId)],[btn('Kembali','market:item:'+p.id)]]));
 }catch(e){await db.from('payments').update({status:'failed',provider_payload:{error:e.message}}).eq('id',payment.id);console.error('VIP group Cashi create failed',e);return ctx.reply('Gagal membuat pembayaran Cashi. Silakan coba lagi.');}
}
async function startSellVipGroup(ctx){
 sessions.set(ctx.from.id,{flow:'sell_group',step:'title',data:{}});
 return ctx.reply('🛒 JUAL GROUP VIP\nMasukkan judul grup VIP Anda.\n\nPastikan bot sudah menjadi admin di grup/channel dan tautan undangan masih aktif.',Markup.inlineKeyboard([[btn('Batal','market:cancel')],[btn('Kembali','menu:vip_group_market')]]));
}
async function showWithdraw(ctx){
 const {data,error}=await db.from('withdrawal_accounts').select('*').eq('telegram_id',ctx.from.id).order('created_at',{ascending:false});
 if(error)throw error;
 const m=await getMember(ctx.from.id);
 const rows=(data||[]).map(a=>[btn(`${a.provider_name} · ${a.account_number} · ${a.account_name}`,'withdraw:account:'+a.id)]);
 rows.push([btn('Tambah rekening / e-wallet','withdraw:add')]);
 rows.push([btn('Riwayat withdraw','withdraw:history')],[btn('Kembali ke dashboard','menu:home')]);
 return ctx.reply(`💸 WITHDRAW\nSaldo tersedia: ${money(m?.wallet_balance||0)}\nMinimal: Rp50.000 · Maksimal: Rp100.000\nReguler: 1 pengajuan per hari. VIP: tanpa batas harian.\n\nPilih rekening/e-wallet atau tambahkan yang baru.`,Markup.inlineKeyboard(rows));
}
async function showWithdrawAccount(ctx,id){
 const a=await result(db.from('withdrawal_accounts').select('*').eq('id',id).eq('telegram_id',ctx.from.id).single());
 return ctx.reply(`🏦 DATA PENCAIRAN\nJenis: ${a.payout_type==='bank'?'Bank':'E-Wallet'}\nProvider: ${a.provider_name}\nNomor: ${a.account_number}\nAtas nama: ${a.account_name}`,Markup.inlineKeyboard([
  [btn('Ajukan Withdraw','withdraw:amount:'+a.id)],
  [btn('Edit data','withdraw:edit:'+a.id),btn('Hapus data','withdraw:delete:'+a.id)],
  [btn('Kembali','menu:withdraw')]
 ]));
}

async function submitWithdrawal(ctx,accountId,amount){
 const w=await result(db.rpc('create_withdrawal_request',{p_telegram_id:ctx.from.id,p_account_id:accountId,p_gross:amount}));
 if(!w?.ok){const msg={insufficient_balance:`Saldo tidak cukup: ${money(w.balance)}.`,daily_limit:'Akun reguler hanya dapat withdraw satu kali per hari. VIP tidak memiliki batas harian.',amount_range:'Nominal harus Rp50.000–Rp100.000.',account_not_found:'Rekening tidak ditemukan.'};return ctx.reply(msg[w.reason]||'Pengajuan withdraw gagal: '+w.reason,Markup.inlineKeyboard([[btn('Kembali','menu:withdraw')]]));}
 const a=await result(db.from('withdrawal_accounts').select('*').eq('id',accountId).single());
 await ctx.reply(`🧾 PENGAJUAN WITHDRAW DITERIMA\nNominal: ${money(amount)}\nFee: Rp7.000\nDiterima: ${money(amount-7000)}\nTujuan: ${a.provider_name} · ${a.account_number}\nAtas nama: ${a.account_name}\nStatus: Menunggu admin.`,Markup.inlineKeyboard([[btn('Dashboard','menu:home')]]));
 await notifyAdmins(ctx.telegram,`💸 PENGAJUAN WITHDRAW\nMember: ${ctx.from.id} @${ctx.from.username||'-'}\nNominal: ${money(amount)} · Fee Rp7.000 · Net ${money(amount-7000)}\nTujuan: ${a.provider_name} (${a.payout_type})\nNomor: ${a.account_number}\nAtas nama: ${a.account_name}\nID: ${w.id}`,Markup.inlineKeyboard([[btn('Buka withdraw','admin:withdraw:'+w.id)]]));
 sessions.delete(ctx.from.id);
 return true;
}
async function sendVipGroupInvite(ctx,listingId){
 const p=await result(db.from('vip_group_listings').select('*').eq('id',listingId).maybeSingle());
 if(!p)return ctx.reply('Pembayaran berhasil, tetapi data grup tidak ditemukan. Hubungi admin.');
 const previous=await db.from('vip_group_access_messages').select('joined_at').eq('listing_id',listingId).eq('buyer_id',ctx.from.id).maybeSingle();
 if(previous.data)return ctx.reply(previous.data.joined_at?'Anda sudah tercatat bergabung dengan Group VIP ini.':'Link undangan sudah dikirim sebelumnya. Silakan cek pesan akses sebelumnya.',Markup.inlineKeyboard([[btn('Kembali','menu:home')]]));
 const sent=await ctx.reply(`✅ Pembayaran Group VIP berhasil!\n\n${p.title}\nSilakan bergabung melalui tombol di bawah. Setelah bot mendeteksi Anda sudah bergabung, pesan tautan undangan ini akan dihapus otomatis.`,Markup.inlineKeyboard([[Markup.button.url('👥 Gabung Group VIP',p.invite_url)],[btn('Kembali ke dashboard','menu:home')]]));
 await db.from('vip_group_access_messages').upsert({listing_id:p.id,buyer_id:ctx.from.id,private_chat_id:ctx.chat.id,message_id:sent.message_id},{onConflict:'listing_id,buyer_id'});
 await ctx.telegram.sendMessage(p.seller_id,`🎉 Group VIP "${p.title}" berhasil terjual. Saldo hasil penjualan 80% sudah ditambahkan ke wallet Anda.`).catch(()=>{});
}
async function notifyAdmins(bot,text,keyboard){
 for(const id of cfg.admins){try{await bot.telegram.sendMessage(id,text,keyboard||{});}catch(e){console.error('admin notify failed',id,e.message);}}
}


async function deliverPaidUnlockOnce(ctx,orderId,link){
 const claim=await result(db.rpc('claim_unlock_delivery',{p_order_id:orderId}));
 if(!claim?.ok)return ctx.reply('Konten sedang dikirim atau sudah pernah dikirim. Periksa pesan sebelumnya.');
 try{
  await ctx.reply('✅ Pembayaran berhasil. Konten dikirim sekarang:');
  await deliverLink(ctx,link);
  await result(db.rpc('mark_unlock_delivered',{p_order_id:orderId}));
 }catch(e){try { const release = await db.rpc('release_unlock_delivery',{p_order_id:orderId}); if (release.error) console.error('Unlock delivery release failed:', release.error.message); } catch (releaseError) { console.error('Unlock delivery release failed:', releaseError.message); } throw e;}
}


async function adminDiagnostics(ctx){
 const settings=await getSettings();
 const lines=[];
 const add=(name,state,detail='')=>lines.push(`${state==='ok'?'✅':state==='warn'?'⚠️':'❌'} ${name}${detail?'\n   '+detail:''}`);
 const chats=Array.isArray(settings.required_chat_ids)?settings.required_chat_ids:cfg.requiredChats;
 if(!chats.length)add('Group/Channel wajib join','warn','Belum diatur — verifikasi join sedang nonaktif.');
 else{
  add('Group/Channel wajib join','ok',`${chats.length} chat tersimpan: ${chats.join(', ')}`);
  for(const chat of chats){
   try{
    const info=await ctx.telegram.getChat(chat);
    const botMember=await ctx.telegram.getChatMember(info.id,ctx.botInfo.id);
    const admin=['creator','administrator'].includes(botMember.status);
    add(`${info.title||info.username||chat}`,admin?'ok':'error',admin?`ID ${info.id} · bot admin`:`ID ${info.id} · status bot: ${botMember.status}; jadikan bot admin agar pengecekan anggota berjalan`);
   }catch(e){add(String(chat),'error',`Chat tidak dapat diakses: ${e.response?.description||e.message}. Periksa ID/username, bot masih di dalam chat, dan bot menjadi admin.`);}
  }
 }
 const joinButtons=Array.isArray(settings.join_buttons)?settings.join_buttons:[];
 add('Tombol join',joinButtons.length?'ok':'warn',joinButtons.length?`${joinButtons.length} tombol terpasang`:'Belum ada tombol join.');
 add('Teks verifikasi',String(settings.join_required_text||'').trim()?'ok':'warn',String(settings.join_required_text||'').trim()?'Sudah diisi':'Masih kosong; teks default akan digunakan.');
 add('Teks dashboard',String(settings.welcome_text||'').trim()?'ok':'warn',String(settings.welcome_text||'').trim()?'Sudah diisi':'Belum diatur; dashboard menggunakan teks bawaan.');
 add('Teks pin',String(settings.pin_text||'').trim()?'ok':'warn',String(settings.pin_text||'').trim()?'Sudah diisi':'Kosong; pesan pin tidak akan dibuat.');
 add('Link Telegram pin',String(settings.pin_telegram_url||'').trim()?'ok':'warn',settings.pin_telegram_url||'Belum diatur.');
 add('Link Website pin',String(settings.pin_website_url||'').trim()?'ok':'warn',settings.pin_website_url||'Belum diatur.');
 add('Teks watermark',String(settings.watermark_text||'').trim()?'ok':'warn',settings.watermark_text||'Belum diatur; watermark teks nonaktif.');
 if(settings.watermark_url&&!/^https:\/\/\S+/i.test(String(settings.watermark_url)))add('URL watermark','error','URL tidak valid.');
 else add('URL watermark',settings.watermark_url?'ok':'warn',settings.watermark_url||'Belum diatur.');
 try{
  const pin=await db.from('dashboard_pins').select('chat_id',{count:'exact',head:true});
  if(pin.error)throw pin.error;
  add('Rekaman pin dashboard','ok',`${pin.count||0} chat memiliki rekaman pesan pin yang dikelola bot.`);
 }catch(e){add('Rekaman pin dashboard','error',e.message);}
 try{
  const spam=await db.from('spam_reports').select('id',{count:'exact',head:true});
  if(spam.error)throw spam.error;
  add('Daftar spam','ok',`${spam.count||0} laporan tercatat.`);
 }catch(e){add('Daftar spam','error',e.message);}
 try{
  const errors=await db.from('bot_error_logs').select('id,source,message,created_at').order('created_at',{ascending:false}).limit(5);
  if(errors.error)throw errors.error;
  add('Log error bot','ok',`${errors.data.length} error terbaru tersimpan.`);
  for(const er of errors.data)lines.push(`   • ${new Date(er.created_at).toLocaleString('id-ID')} [${er.source}] ${String(er.message).slice(0,180)}`);
 }catch(e){add('Log error bot','warn','Tabel log error belum tersedia. Jalankan migration admin_diagnostics.sql.');}
 return '🩺 DIAGNOSTIK PANEL ADMIN\n\n'+lines.join('\n\n')+'\n\nStatus diperiksa langsung saat tombol ini dibuka. Jika group/channel dihapus, bot dikeluarkan, atau kehilangan admin, item terkait akan tampil ❌.';
}
function register(bot){
 bot.use(async(ctx,next)=>{if(ctx.from){await upsertMember(ctx).catch(e=>console.error('member activity update failed',e.message));if(!ADMIN(ctx.from.id)){const current=await getMember(ctx.from.id).catch(()=>null);const isStart=ctx.message?.text?.startsWith('/start');if(current?.is_banned&&!isStart){if(ctx.callbackQuery)await ctx.answerCbQuery('Akun diblokir. Hubungi admin.').catch(()=>{});else await ctx.reply('Anda telah dibanned. Jika merasa tidak melanggar aturan, silakan hubungi admin.').catch(()=>{});return;} }if(ctx.message&&!ADMIN(ctx.from.id)){const now=Date.now();const recent=(rateBuckets.get(ctx.from.id)||[]).filter(t=>now-t<10000);recent.push(now);rateBuckets.set(ctx.from.id,recent);if(recent.length>=9){if(!spamNotified.has(ctx.from.id)||now-spamNotified.get(ctx.from.id)>60000){spamNotified.set(ctx.from.id,now);const sample=ctx.message.text||ctx.message.caption||ctx.message.media_group_id||ctx.message.message_id;await logEvent(ctx.from.id,'spam',{count:recent.length,window_seconds:10,sample:String(sample).slice(0,300)}).catch(()=>{});await db.from('spam_reports').insert({telegram_id:ctx.from.id,reason:'Rate limit: 9+ messages in 10 seconds',sample:String(sample).slice(0,300),severity:2}).catch(()=>{});}await ctx.reply('Terlalu banyak pesan dalam waktu singkat. Silakan tunggu beberapa saat.').catch(()=>{});return;}}}return next();});
 bot.start(async ctx=>{
   await upsertMember(ctx);
   await logEvent(ctx.from.id,'start');
   try {
     const quotaRefresh=await db.rpc('refresh_regular_daily_quota',{p_telegram_id:ctx.from.id});
     if(quotaRefresh.error)console.error('Daily quota refresh failed:',quotaRefresh.error.message);
   } catch(quotaError) { console.error('Daily quota refresh failed:',quotaError.message); }
   const m=await getMember(ctx.from.id);
   if(m?.is_banned)return ctx.reply('Anda dibanned. Silakan hubungi admin jika merasa tidak melanggar aturan.');
   const loading=await ctx.reply('⏳ Memuat...');
   try {
     await showStartPin(ctx);
     const payload=ctx.startPayload||'';
     if(payload.startsWith('ref_')){
       const referrer=Number(payload.slice(4));
       if(Number.isSafeInteger(referrer)&&referrer>0){
         const awarded=await db.rpc('award_referral',{p_referrer_id:referrer,p_referred_id:ctx.from.id});
         if(awarded.error)console.error('Referral award failed',awarded.error.message);
         else if(awarded.data?.ok&&!awarded.data?.already)await ctx.telegram.sendMessage(referrer,'🎉 Referral baru berhasil! Saldo bertambah Rp50.').catch(()=>{});
       }
       if(!await verify(ctx))return;
       return await home(ctx);
     }
     if(payload.startsWith('share_')){
       const match=payload.match(/^share_([0-9a-f-]+)_(\\d+)$/i);
       if(match){
         const linkId=match[1],sharer=Number(match[2]);
         if(Number.isSafeInteger(sharer)&&sharer>0&&sharer!==ctx.from.id){
           const {error}=await db.from('link_share_clicks').upsert({link_id:linkId,sharer_id:sharer,visitor_id:ctx.from.id},{onConflict:'link_id,visitor_id',ignoreDuplicates:true});
           if(error)console.error('Share click record failed',error.message);
           else {
             const count=await db.from('link_share_clicks').select('*',{count:'exact',head:true}).eq('link_id',linkId).eq('sharer_id',sharer);
             await ctx.telegram.sendMessage(sharer,`📈 Link share dibuka. Progres: ${count.count||0}`).catch(()=>{});
           }
         }
         const member=await getMember(ctx.from.id);
         const activeVip=Boolean(member?.vip_until&&new Date(member.vip_until)>new Date()&&member.status==='vip');
         if(!activeVip&&!await verify(ctx))return;
         return await openLink(ctx,linkId);
       }
     }
     if(payload.startsWith('link_')){
       const id=payload.slice(5);
       const member=await getMember(ctx.from.id);
       const activeVip=Boolean(member?.vip_until&&new Date(member.vip_until)>new Date()&&member.status==='vip');
       if(!activeVip&&!await verify(ctx)){sessions.set(ctx.from.id,{flow:'pending_link',linkId:id});return;}
       return await openLink(ctx,id);
     }
     if(!await verify(ctx))return;
     return await home(ctx);
   } finally {
     await ctx.telegram.deleteMessage(ctx.chat.id,loading.message_id).catch(()=>{});
   }
 });
 bot.command('admin',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.reply('Akses admin ditolak.');await ctx.reply('Panel Admin',adminMenu());});
 bot.command('id',ctx=>ctx.reply(`Telegram ID: ${ctx.from.id}`));
 bot.command('vip',async ctx=>showVipListings(ctx));
 bot.on('message',async (ctx,next)=>{const shared=ctx.message.chat_shared;if(!shared)return next();const state=sessions.get(ctx.from.id);if(!state||state.flow!=='chat_register'||Number(shared.request_id)!==Number(state.requestId))return;try{const chat=await ctx.telegram.getChat(shared.chat_id);const me=ctx.botInfo?.id||(await ctx.telegram.getMe()).id;const member=await ctx.telegram.getChatMember(chat.id,me);if(!['administrator','creator'].includes(member.status)){await ctx.reply('Maaf, bot belum menjadi admin di chat tersebut. Tambahkan bot sebagai admin lalu pilih kembali.',Markup.removeKeyboard());sessions.delete(ctx.from.id);return;}const actualKind=chat.type==='channel'?'channel':'group';if(actualKind!==state.kind){await ctx.reply('Jenis chat tidak sesuai. Silakan pilih '+(state.kind==='group'?'grup':'channel')+' yang benar.',Markup.removeKeyboard());return;}const {error}=await db.from('user_managed_chats').upsert({telegram_id:ctx.from.id,chat_id:String(chat.id),chat_type:actualKind,title:chat.title||chat.username||'Telegram Chat',username:chat.username||null,is_bot_admin:true,updated_at:new Date().toISOString()},{onConflict:'telegram_id,chat_id'});if(error)throw error;sessions.delete(ctx.from.id);await ctx.reply(`✅ ${actualKind==='group'?'Grup':'Channel'} berhasil disimpan.\nNama: ${chat.title||'-'}\nID: ${chat.id}\nStatus bot: Admin`,Markup.removeKeyboard());}catch(e){console.error('chat register failed',e);await ctx.reply('Chat gagal disimpan. Pastikan bot sudah menjadi admin dan coba lagi.',Markup.removeKeyboard());}});
bot.on('text',async ctx=>{if(await handleText(ctx))return;if(!await requireMember(ctx))return;await ctx.reply('Gunakan menu dashboard.',menu());});
 bot.on(['photo','video','document'],async ctx=>{if(await handleMedia(ctx))return;if(!await requireMember(ctx))return;await ctx.reply('Media diterima.');});
 bot.action('verify:check',async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');if(await isJoined(ctx)){await ctx.deleteMessage().catch(()=>{});const pending=sessions.get(ctx.from.id);if(pending?.flow==='pending_link'){sessions.delete(ctx.from.id);return openLink(ctx,pending.linkId);}await home(ctx);}else await ctx.reply('Belum terdeteksi join. Pastikan sudah join semua grup/channel lalu cek kembali.');});
 bot.action('social:noop',async ctx=>ctx.answerCbQuery('Tugas ini sudah selesai.'));
 bot.action(/^social:open:([0-9a-f-]+):(\d+)$/i,async ctx=>{await ctx.answerCbQuery('Membuka tautan...');const l=await result(db.from('links').select('*').eq('id',ctx.match[1]).eq('is_active',true).maybeSingle());if(!l)return ctx.reply('Link sudah tidak tersedia.');const index=Number(ctx.match[2]),item=(l.required_socials||[])[index];if(!item)return ctx.reply('Tugas sosial media tidak ditemukan.');return ctx.reply(`🌐 Buka ${item.name}. Setelah selesai, kembali ke Telegram lalu tekan “Saya sudah kembali”.`,Markup.inlineKeyboard([[Markup.button.url(`Buka ${item.name}`,item.url)],[btn('Saya sudah kembali','social:done:'+l.id+':'+index)]]));});
 bot.action(/^social:done:([0-9a-f-]+):(\d+)$/i,async ctx=>{await ctx.answerCbQuery('⏳ Memproses 3 detik...');const l=await result(db.from('links').select('*').eq('id',ctx.match[1]).eq('is_active',true).maybeSingle());if(!l)return ctx.reply('Link sudah tidak tersedia.');const index=Number(ctx.match[2]),socials=l.required_socials||[];if(!socials[index])return ctx.reply('Tugas sosial media tidak ditemukan.');const current=await getTaskProgress(ctx.from.id,l.id);const done=Array.isArray(current?.social_done)?current.social_done:[];if(!done.includes(index))done.push(index);await saveTaskProgress(ctx.from.id,l.id,{social_done:done});const progress=await ctx.reply('⏳ Memproses: ▰░░░░░░░░░ 10%');await new Promise(r=>setTimeout(r,1000));await ctx.telegram.editMessageText(ctx.chat.id,progress.message_id,undefined,'⏳ Memproses: ▰▰▰▰▰░░░░░ 60%').catch(()=>{});await new Promise(r=>setTimeout(r,1000));await ctx.telegram.editMessageText(ctx.chat.id,progress.message_id,undefined,'✅ Memproses: ▰▰▰▰▰▰▰▰▰▰ 100%').catch(()=>{});await new Promise(r=>setTimeout(r,1000));if(done.length<socials.length)return showSocialUnlock(ctx,l);if(Number(l.required_shares||0)>0)return showShareTask(ctx,l);return completeTaskUnlock(ctx,l);});
  const helpTopics={
    links:'🔗 ALL LINK: kumpulan link publik yang dibuat pengguna. Pilih judul untuk membuka link.',
    mylinks:'👤 MY LINK: link milik Anda. Pilih link untuk mengubah judul, syarat, password, masa berlaku, atau menghapus link.',
    create:'➕ SUB UNLOCK: tekan Buat Sub Unlock, kirim teks/foto/video/dokumen, tekan Selesai, isi judul, lalu atur syarat pembuka.',
    social:'🌐 SUB UNLOCK SOSIAL MEDIA: masukkan 2–5 tautan YouTube, Facebook, WhatsApp, atau lainnya. Pengunjung membuka tautan, kembali ke Telegram, tekan Saya sudah kembali, lalu ikuti progres. Bot tidak dapat memastikan subscribe/follow pada platform luar.',
    vip:'👑 VIP PASS: keanggotaan untuk membuka All Link tanpa menyelesaikan tugas/password. Total kuota mengikuti paket dan dapat digunakan selama masa aktif. Setelah masa VIP berakhir, sisa kuota tidak berlaku. Akun reguler mendapat kuota harian sesuai sistem bot.',
    version:`🤖 VERSI BOT: ${BOT_VERSION}\n\nAnda menggunakan versi bot ${BOT_VERSION}.`,
    donate:'💖 DONASI: pilih jumlah Telegram Stars dan konfirmasi pembayaran melalui Telegram. Terima kasih. Support Anda selalu menjadi kebahagiaan buat kami.',
    wallet:'💰 SALDO: saldo akun dapat digunakan untuk membuka link atau mengajukan penarikan melalui menu Withdraw.',
    market:'👥 JUAL/BELI GROUP VIP: pilih Beli untuk melihat grup yang tersedia. Pilih Jual untuk mengajukan grup dengan judul, keterangan, kapasitas anggota, dan tautan undangan. Pengajuan akan diperiksa admin terlebih dahulu.',
    withdraw:'💸 WITHDRAW: tambahkan rekening bank/e-wallet, lalu ajukan penarikan sesuai batas nominal yang tersedia. Akun reguler memiliki batas pengajuan harian, sedangkan akun VIP mengikuti ketentuan VIP. Admin akan memproses transfer dan memberi pemberitahuan jika disetujui atau ditolak.',
    referral:'🎁 REFERRAL: bagikan tautan referral Anda. Teman perlu membuka bot melalui tautan tersebut dan menekan Start agar tercatat sebagai referral.'
  };
  for(const [key,body] of Object.entries(helpTopics))bot.action('help:'+key,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');return ctx.reply(body,Markup.inlineKeyboard([[btn('Kembali ke bantuan','menu:help')],[btn('Dashboard','menu:home')]]));});
  bot.action('admin:guide',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');await ctx.answerCbQuery('⏳ Memproses...');return ctx.reply(`📘 PANDUAN PANEL ADMIN

👥 CEK MEMBER: cari member menggunakan username atau Telegram ID. Anda dapat melihat link, mengubah status VIP, memblokir, atau membuka blokir.

🔗 KELOLA LINK: lihat link publik, pemilik, konten, edit judul, atau hapus link.

📢 BROADCAST: kirim pesan/foto ke member atau grup/channel. Selalu review sebelum mengirim.

📊 STATISTIK: ringkasan jumlah member, link, VIP, banned, dan aktivitas 24 jam.

💳 HARGA DIRECT UNLOCK: ubah harga global akses langsung. Perubahan memperbarui harga pada semua link yang sudah dibuat.

👑 PAKET & GRUP VIP: buka Paket VIP Pass untuk mengatur harga paket 1, 3, 4, 5, 6, 7 hari. Paket baru 3/4/6/7 hari nonaktif sampai admin mengisi harga minimal Rp2.000 dan mengaktifkannya. Setiap hari memberi 10 kuota total. Produk Grup VIP di menu yang sama adalah undangan grup/channel, terpisah dari VIP Pass.

📣 PENGATURAN JOIN: atur chat wajib join, tombol join, teks verifikasi, dan teks dashboard.

📌 PIN & WATERMARK: atur pesan pin “Join saluran resmi bot”, tombol Telegram/Website, teks watermark, serta URL watermark. Watermark tampil pada konten yang dikirim melalui link.

🧹 PEMBERSIHAN: konten teks/foto/video/dokumen yang dikirim dari link otomatis dihapus setelah durasi yang dipilih pemilik link, 1–24 jam (default 24 jam). Pesan lain seperti menu bot tidak ikut dihapus.

⚠️ Jangan pernah membagikan BOT_TOKEN, SUPABASE_SERVICE_ROLE_KEY, atau CASHI_SECRET_KEY.`,Markup.inlineKeyboard([[btn('Pin & Watermark','admin:branding')],[btn('Kembali ke Panel Admin','admin:back')]]));});
  bot.action('admin:branding',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');await ctx.answerCbQuery('⏳ Memproses...');const st=await getSettings();return ctx.reply(`⚙️ PIN & WATERMARK\n\n📌 Teks pin: ${st.pin_text?'Sudah diatur':'BELUM DIATUR'}\n🔗 Telegram: ${st.pin_telegram_url||'Belum diatur'}\n🌐 Website: ${st.pin_website_url||'Belum diatur'}\n💧 Teks watermark: ${st.watermark_text||'Belum diatur'}\n🔗 URL watermark: ${st.watermark_url||'Belum diatur'}`,Markup.inlineKeyboard([[btn('Periksa status & error','admin:diagnostics')],[btn('Edit teks pin','admin:pintext')],[btn('Link Telegram pin','admin:pintg'),btn('Link Website pin','admin:pinweb')],[btn('Teks watermark','admin:wmtext')],[btn('Link watermark','admin:wmurl')],[btn('Kembali ke Panel Admin','admin:back')]]));});
 const settingActions=[['admin:pintext','pin_text','Kirim teks pin baru:'],['admin:pintg','pin_telegram','Kirim URL Telegram (https://...).'],['admin:pinweb','pin_website','Kirim URL website (https://...).'],['admin:wmtext','watermark_text','Kirim teks watermark. Kirim - untuk menonaktifkan:'],['admin:wmurl','watermark_url','Kirim URL watermark atau - untuk tanpa tautan:']];
  for(const [action,step,prompt] of settingActions)bot.action(action,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');sessions.set(ctx.from.id,{flow:'admin',step});await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply(prompt);});
  bot.action('admin:cancel',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');sessions.delete(ctx.from.id);await ctx.answerCbQuery('Dibatalkan');return ctx.reply('Panel Admin',adminMenu());});
 bot.action('admin:back',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply('Panel Admin',adminMenu());});
  bot.action(/^mychats:list:(group|channel)$/,async ctx=>{await ctx.answerCbQuery('Memuat daftar...');const kind=ctx.match[1];const {data,error}=await db.from('user_managed_chats').select('chat_id,title,username,is_bot_admin').eq('telegram_id',ctx.from.id).eq('chat_type',kind).order('title');if(error)throw error;const rows=(data||[]).map(c=>[btn(`${c.title} · ${c.chat_id}`,`mychats:delete:${kind}:${c.chat_id}`)]);rows.push([btn('Tambah '+(kind==='group'?'Grup':'Channel'),'mychats:'+kind)]);rows.push([btn('Kembali ke Profil','menu:profile')]);return ctx.reply(`👤 MY ${kind.toUpperCase()}\nPilih item untuk menghapusnya. Chat yang tersimpan dapat dipilih saat mengatur Sub Unlock.`,Markup.inlineKeyboard(rows));});
bot.action(/^mychats:delete:(group|channel):(-?\d+)$/,async ctx=>{const kind=ctx.match[1],chatId=ctx.match[2];const {error}=await db.from('user_managed_chats').delete().eq('telegram_id',ctx.from.id).eq('chat_id',chatId).eq('chat_type',kind);if(error)throw error;await ctx.answerCbQuery('Dihapus');const {data}=await db.from('user_managed_chats').select('chat_id,title').eq('telegram_id',ctx.from.id).eq('chat_type',kind);const rows=(data||[]).map(c=>[btn(`${c.title} · ${c.chat_id}`,`mychats:delete:${kind}:${c.chat_id}`)]);rows.push([btn('Tambah '+(kind==='group'?'Grup':'Channel'),'mychats:'+kind)],[btn('Kembali ke Profil','menu:profile')]);return ctx.editMessageText(`👤 MY ${kind.toUpperCase()}\nPilih item untuk menghapusnya.`,Markup.inlineKeyboard(rows));});
bot.action(/^mychats:(group|channel)$/,async ctx=>{await ctx.answerCbQuery('Pilih chat Telegram...');const kind=ctx.match[1];const requestId=Number(String(Date.now()).slice(-8));sessions.set(ctx.from.id,{flow:'chat_register',kind,requestId});const request={text:kind==='group'?'📥 Pilih grup untuk disimpan':'📥 Pilih channel untuk disimpan',request_chat:{request_id:requestId,chat_is_channel:kind==='channel',chat_is_forum:false,bot_is_member:true}};return ctx.reply(kind==='group'?'Pilih grup Telegram yang akan digunakan untuk Sub Unlock.':'Pilih channel Telegram yang akan digunakan untuk Sub Unlock.',Markup.keyboard([[request],['Batal']]).oneTime().resize());});
bot.action('menu:home',async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');if(await requireMember(ctx))await home(ctx,true);});
 bot.action(/^menu:(.+)$/,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');if(!await requireMember(ctx))return;const key=ctx.match[1];if(key==='profile'){const m=await getMember(ctx.from.id);const {data:ledger}=await db.from('wallet_transactions').select('amount,transaction_type').eq('telegram_id',ctx.from.id).limit(500);const totals=(ledger||[]).reduce((a,x)=>{a[x.transaction_type]=(a[x.transaction_type]||0)+Number(x.amount||0);return a;},{});const vip=m?.vip_until&&new Date(m.vip_until)>new Date()&&m.status==='vip';return ctx.reply(`👤 PROFIL\nID: ${ctx.from.id}\nUsername: ${ctx.from.username?'@'+ctx.from.username:'-'}\nStatus: ${vip?'👑 VIP':'Regular'}\nVIP sampai: ${m?.vip_until||'-'}\nKuota VIP tersisa: ${vip?Number(m.vip_unlock_quota_remaining||0):0}/${vip?Number(m.vip_unlock_quota_total||0):0}\n🍀 Kuota reguler hari ini: ${Math.max(0,Number(m?.daily_free_limit||0)-Number(m?.daily_free_used||0))}/${Number(m?.daily_free_limit||0)}\n💰 Saldo tersedia: Rp${Number(m?.wallet_balance||0).toLocaleString('id-ID')}\n🛍️ Pendapatan jual Group VIP: ${money(totals.vip_group_sale||0)}\n🎁 Pendapatan referral: ${money(totals.referral_reward||0)}\n🎁 Free unlock: ${Number(m?.free_unlocks||0)}`,Markup.inlineKeyboard([[btn('My Link','menu:my_links'),btn('Referral & Reward','menu:referral')],[btn('My Group','mychats:list:group'),btn('My Channel','mychats:list:channel')],[btn('Kembali','menu:home')]]));}if(key==='referral'){const url=cfg.botUsername?`https://t.me/${cfg.botUsername}?start=ref_${ctx.from.id}`:'BOT_USERNAME belum diatur.';const {count}=await db.from('referrals').select('*',{count:'exact',head:true}).eq('referrer_id',ctx.from.id);const m=await getMember(ctx.from.id);return ctx.reply(`🎁 REFERRAL\nBagikan link ini kepada teman. Reward Rp50 diberikan untuk setiap akun unik yang membuka bot melalui link dan menekan Start.\n\nReferral berhasil: ${count||0}\nSaldo: Rp${Number(m?.wallet_balance||0).toLocaleString('id-ID')}\nFree unlock: ${Number(m?.free_unlocks||0)}\n\n${url}`,Markup.inlineKeyboard([[btn('Kembali ke profil','menu:profile')]]));}if(key==='help')return ctx.reply('🆘 PUSAT BANTUAN & TUTORIAL\\n\\nPilih topik yang ingin dipelajari.',Markup.inlineKeyboard([[btn('All Link · daftar link publik','help:links')],[btn('My Link · link milik saya','help:mylinks')],[btn('Sub Unlock · cara membuat','help:create')],[btn('Sub Unlock · sosial media','help:social')],[btn('VIP Pass · penjelasan','help:vip')],[btn('Jual / Beli Group VIP','help:market')],[btn('Saldo','help:wallet'),btn('Cara Referral','help:referral')],[btn('Withdraw','help:withdraw')],[btn('Versi Bot','help:version')],[btn('Donasi & dukungan','help:donate')],[btn('Kembali','menu:home')]]));if(key==='vip_group_market')return showVipMarket(ctx);if(key==='withdraw')return showWithdraw(ctx);if(key==='donate')return ctx.reply('Pilih jumlah Telegram Stars untuk donasi:',Markup.inlineKeyboard([[btn('25 Stars','donate:25'),btn('50 Stars','donate:50')],[btn('75 Stars','donate:75'),btn('100 Stars','donate:100')],[btn('200 Stars','donate:200')]]));if(key==='vip')return startVipProducts(ctx);if(key==='vip_pass')return startVipPackages(ctx);if(key==='top')return showTopLinks(ctx,0);if(key==='links')return showPublicLinks(ctx,0);if(key==='my_links')return showUserLinks(ctx,0);});
 bot.action('create:start',async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');if(await requireMember(ctx))await createStart(ctx);});
 bot.action('create:finish',async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');await finishCreate(ctx);});bot.action('create:cancel',async ctx=>{sessions.delete(ctx.from.id);await ctx.answerCbQuery('Dibatalkan');await home(ctx);});
 bot.action(/^link:settings:(.+)$/,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');if(!await requireMember(ctx))return;await showCreatePanel(ctx,ctx.match[1]);});
 bot.action(/^link:(title|group|channel|expire|password|autodelete|social|shares)$/,async ctx=>{const s=sessions.get(ctx.from.id);if(!s?.linkId)return ctx.answerCbQuery('Pilih link dahulu');const field=ctx.match[1];if(field==='social'){s.field='social';s.flow='link_edit';s.panelMessageId=ctx.callbackQuery.message.message_id;s.panelChatId=ctx.callbackQuery.message.chat.id;await ctx.answerCbQuery('⏳ Memproses...');return ctx.telegram.editMessageText(s.panelChatId,s.panelMessageId,undefined,'Kirim 2 sampai 5 sosial media, satu per baris. Format: YouTube | https://...\nKirim - untuk menghapus semuanya.',Markup.inlineKeyboard([[btn('Batal / Kembali','link:settings:'+s.linkId)]]));}if(field==='autodelete'){s.field='autodelete';s.flow='link_edit';s.panelMessageId=ctx.callbackQuery.message.message_id;s.panelChatId=ctx.callbackQuery.message.chat.id;await ctx.answerCbQuery('⏳ Memproses...');return ctx.telegram.editMessageText(s.panelChatId,s.panelMessageId,undefined,'Masukkan durasi hapus otomatis dalam jam (1 sampai 24). Default 24 jam.',Markup.inlineKeyboard([[btn('Batal / Kembali','link:settings:'+s.linkId)]]));}s.field=field;s.flow='link_edit';s.panelMessageId=ctx.callbackQuery.message.message_id;s.panelChatId=ctx.callbackQuery.message.chat.id;await ctx.answerCbQuery('⏳ Memproses...');const prompts={title:`✏️ JUDUL SAAT INI\n${(await result(db.from('links').select('title').eq('id',s.linkId).single())).title}\n\nSilakan kirim teks untuk mengganti judul.`,group:'Kirim ID grup atau @username. Bot wajib menjadi admin. Kirim - untuk menghapus syarat grup.',channel:'Kirim ID channel atau @username. Bot wajib menjadi admin. Kirim - untuk menghapus syarat channel.',expire:'Masukkan masa berlaku dalam menit, contoh 45.',password:'Masukkan password baru. Kirim - untuk menghapus password.',shares:'Masukkan jumlah orang yang harus membuka bot dari tautan share (0 sampai 100).',price:'Masukkan harga akses langsung dalam rupiah (minimal 2.000).',autodelete:'Masukkan durasi hapus otomatis (1 sampai 24 jam).',social:'Kirim 2 sampai 5 sosial media, satu per baris. Format: YouTube | https://...'};const rows=[];if(field==='group'||field==='channel'){const {data:owned}=await db.from('user_managed_chats').select('chat_id,title').eq('telegram_id',ctx.from.id).eq('chat_type',field).eq('is_bot_admin',true).limit(10);for(const c of (owned||[]))rows.push([btn(c.title,`link:pickchat:${field}:${c.chat_id}`)]);}rows.push([btn('Batal / Kembali','link:settings:'+s.linkId)]);await ctx.telegram.editMessageText(s.panelChatId,s.panelMessageId,undefined,prompts[field]||'Kirim nilai baru:',Markup.inlineKeyboard(rows));});
 bot.action(/^link:pickchat:(group|channel):(-?\\d+)$/,async ctx=>{const kind=ctx.match[1],chatId=ctx.match[2];const own=await result(db.from('user_managed_chats').select('*').eq('telegram_id',ctx.from.id).eq('chat_id',chatId).eq('chat_type',kind).eq('is_bot_admin',true).single());const me=ctx.botInfo?.id||(await ctx.telegram.getMe()).id;const member=await ctx.telegram.getChatMember(chatId,me);if(!['administrator','creator'].includes(member.status)){await ctx.answerCbQuery('Bot bukan admin di chat ini');return;}const st=sessions.get(ctx.from.id);if(!st?.linkId)return ctx.answerCbQuery('Panel link tidak ditemukan');const current=await result(db.from('links').select('required_groups,required_channels').eq('id',st.linkId).eq('owner_id',ctx.from.id).single());const arr=kind==='group'?(current.required_groups||[]):(current.required_channels||[]);if(!arr.includes(String(chatId)))arr.push(String(chatId));const patch=kind==='group'?{required_groups:arr.slice(0,2)}:{required_channels:arr.slice(0,2)};const {error}=await db.from('links').update(patch).eq('id',st.linkId).eq('owner_id',ctx.from.id);if(error)throw error;await ctx.answerCbQuery('Chat disimpan');await ctx.deleteMessage().catch(()=>{});return showCreatePanel(ctx,st.linkId,true);});
 bot.action('link:done',async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');const s=sessions.get(ctx.from.id);if(s?.flow==='create'&&s.step==='configure')return createLink(ctx);if(s?.linkId){const l=await result(db.from('links').select('id,title').eq('id',s.linkId).eq('owner_id',ctx.from.id).single());const share=cfg.botUsername?`https://t.me/${cfg.botUsername}?start=link_${l.id}`:`Link ID: ${l.id} (isi BOT_USERNAME untuk link share)`;return ctx.reply(`Sub Unlock selesai.\nJudul: ${l.title}\nLink: ${share}`);}await ctx.reply('Pengaturan tersimpan.');});
 bot.action('link:delete',async ctx=>{const s=sessions.get(ctx.from.id);if(!s?.linkId)return ctx.answerCbQuery('Pilih link dahulu');await db.from('links').delete().eq('id',s.linkId).eq('owner_id',ctx.from.id);sessions.delete(ctx.from.id);await ctx.answerCbQuery('Link dihapus');await home(ctx);});
 bot.action(/^myLink:([0-9a-f-]+)$/i,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');if(!await requireMember(ctx))return;return showCreatePanel(ctx,ctx.match[1]);});
 bot.action(/^unlock:tasks:([0-9a-f-]+)$/i,async ctx=>{await ctx.answerCbQuery('Membuka tugas...');const l=await result(db.from('links').select('*').eq('id',ctx.match[1]).eq('is_active',true).maybeSingle());if(!l)return ctx.reply('Link tidak tersedia.');return continueTaskUnlock(ctx,l);});
 bot.action(/^unlock:pay:([0-9a-f-]+)$/i,async ctx=>{await ctx.answerCbQuery('');const l=await result(db.from('links').select('id,title,is_active').eq('id',ctx.match[1]).maybeSingle());if(!l||!l.is_active)return ctx.reply('Link tidak tersedia.');return showDirectUnlockWarning(ctx,l);});
  bot.action(/^unlock:confirm:([0-9a-f-]+)$/i,async ctx=>{await ctx.answerCbQuery('Membuat QR pembayaran...');const l=await result(db.from('links').select('*').eq('id',ctx.match[1]).eq('is_active',true).maybeSingle());if(!l)return ctx.reply('Link tidak tersedia.');return startDirectPayment(ctx,l,'cashi');});
 bot.action(/^unlock:free:([0-9a-f-]+)$/i,async ctx=>{await ctx.answerCbQuery('Memeriksa tugas...');const l=await result(db.from('links').select('*').eq('id',ctx.match[1]).eq('is_active',true).maybeSingle());if(!l)return ctx.reply('Link tidak tersedia.');return continueTaskUnlock(ctx,l);});
 bot.action(/^unlock:wallet:([0-9a-f-]+)$/i,async ctx=>{await ctx.answerCbQuery('');const l=await result(db.from('links').select('id,title,is_active').eq('id',ctx.match[1]).maybeSingle());if(!l||!l.is_active)return ctx.reply('Link tidak tersedia.');return showDirectUnlockWarning(ctx,l);});
  bot.action(/^unlock:cashi:([0-9a-f-]+)$/i,async ctx=>{await ctx.answerCbQuery('');const l=await result(db.from('links').select('id,title,is_active').eq('id',ctx.match[1]).maybeSingle());if(!l||!l.is_active)return ctx.reply('Link tidak tersedia.');return showDirectUnlockWarning(ctx,l);});
  bot.action(/^unlock:sharecheck:([0-9a-f-]+)$/i,async ctx=>{await ctx.answerCbQuery('Memeriksa progres...');const l=await result(db.from('links').select('*').eq('id',ctx.match[1]).eq('is_active',true).maybeSingle());if(!l)return ctx.reply('Link tidak tersedia.');return showShareTask(ctx,l);});
 bot.action(/^userlink:(.+)$/,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');return openLink(ctx,ctx.match[1]);});
 bot.action(/^link:check:(.+)$/,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');const l=await result(db.from('links').select('*').eq('id',ctx.match[1]).eq('is_active',true).single());return continueTaskUnlock(ctx,l);});
 bot.action(/^admin:members:\d+$/,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');sessions.set(ctx.from.id,{flow:'admin',step:'member_search'});await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply('Kirim username atau Telegram ID member yang ingin dicari.');});
 bot.action(/^admin:member:(\d+)$/,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');await ctx.answerCbQuery('⏳ Memproses...');await adminMember(ctx,Number(ctx.match[1]));});
 bot.action(/^admin:(ban|unban|setvip|setregular):(\d+)$/,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const action=ctx.match[1],id=Number(ctx.match[2]);const current=await getMember(id);const activeVip=current?.vip_until&&new Date(current.vip_until)>new Date();const patch=action==='ban'?{is_banned:true,banned_at:new Date().toISOString(),status:'banned'}:action==='unban'?{is_banned:false,banned_at:null,status:activeVip?'vip':'regular'}:action==='setvip'?{vip_until:new Date(Date.now()+86400000).toISOString(),vip_source:'admin',status:'vip',vip_unlock_quota_total:(activeVip?Number(current?.vip_unlock_quota_total||0):0)+10,vip_unlock_quota_remaining:(activeVip?Number(current?.vip_unlock_quota_remaining||0):0)+10}:{vip_until:null,vip_source:null,status:'regular',vip_unlock_quota_total:0,vip_unlock_quota_remaining:0};await updateMember(id,patch);await ctx.answerCbQuery('Status diperbarui');await adminMember(ctx,id);if(action==='ban')await ctx.telegram.sendMessage(id,'Anda dibanned, silakan hubungi admin jika merasa tidak melanggar aturan.').catch(()=>{});});
 bot.action('admin:broadcast',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');sessions.set(ctx.from.id,{flow:'broadcast',step:'text'});await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply('Kirim teks broadcast. Untuk foto, kirim foto lalu caption atau gunakan tombol Review.');});
 bot.action(/^bc:(users|chats|all)$/,async ctx=>{const s=sessions.get(ctx.from.id);if(!ADMIN(ctx.from.id)||!s)return ctx.answerCbQuery('Tidak diizinkan');s.target=ctx.match[1];await ctx.answerCbQuery('⏳ Memproses...');await broadcastReview(ctx);});
 bot.action('bc:skipcaption',async ctx=>{const s=sessions.get(ctx.from.id);if(!ADMIN(ctx.from.id)||!s)return ctx.answerCbQuery('Tidak diizinkan');s.caption='';s.step='target';await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply('Pilih target:',Markup.inlineKeyboard([[btn('Semua pengguna','bc:users'),btn('Grup/Channel','bc:chats')],[btn('Semua target','bc:all'),btn('Review','bc:review')]]));});
 bot.action('bc:review',async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');await broadcastReview(ctx);});bot.action('bc:send',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');await ctx.answerCbQuery('⏳ Memproses...');await broadcastSend(ctx);});bot.action('bc:cancel',async ctx=>{sessions.delete(ctx.from.id);await ctx.answerCbQuery('Broadcast dibatalkan');await ctx.reply('Broadcast dibatalkan.');});
 bot.action('admin:stats',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const [members,links,vips,banned,online]=await Promise.all([db.from('members').select('*',{count:'exact',head:true}),db.from('links').select('*',{count:'exact',head:true}),db.from('members').select('*',{count:'exact',head:true}).gt('vip_until',new Date().toISOString()),db.from('members').select('*',{count:'exact',head:true}).eq('is_banned',true),db.from('members').select('*',{count:'exact',head:true}).gt('last_seen_at',new Date(Date.now()-24*3600000).toISOString())]);await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply(`Statistik\nMember: ${members.count||0}\nLink: ${links.count||0}\nVIP aktif: ${vips.count||0}\nBanned: ${banned.count||0}\nAktif 24 jam: ${online.count||0}`);});
 bot.action(/^admin:links:\d+$/,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');await ctx.answerCbQuery('⏳ Memproses...');const {data}=await db.from('links').select('id,title,owner_id,content_type').order('created_at',{ascending:false}).limit(20);const rows=(data||[]).map(l=>[btn(`${l.title} · owner ${l.owner_id}`,'admin:link:'+l.id)]);await ctx.reply('Pilih link untuk melihat, mengedit, atau menghapus:',Markup.inlineKeyboard(rows.length?rows:[[btn('Belum ada link','admin:links:0')]]));});
 bot.action(/^admin:link:([0-9a-f-]+)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const l=await result(db.from('links').select('*').eq('id',ctx.match[1]).single());await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply(`Link: ${l.title}\nOwner: ${l.owner_id}\nJenis: ${l.content_type}\nKonten: ${JSON.stringify(l.content).slice(0,800)}\nTarget: ${JSON.stringify(l.required_groups)} / ${JSON.stringify(l.required_channels)}`,Markup.inlineKeyboard([[btn('Edit judul','admin:linktitle:'+l.id),btn('Hapus link','admin:linkdelete:'+l.id)]]));});
 bot.action(/^admin:linktitle:([0-9a-f-]+)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');sessions.set(ctx.from.id,{flow:'admin',step:'admin_link_title',linkId:ctx.match[1]});await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply('Masukkan judul link baru:');});
 bot.action(/^admin:linkdelete:([0-9a-f-]+)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const {error}=await db.from('links').delete().eq('id',ctx.match[1]);if(error)throw error;await ctx.answerCbQuery('Link dihapus');await ctx.reply('Link berhasil dihapus.');});
 bot.action('market:buy',async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');return showVipListings(ctx);});
 bot.action('market:sell',async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');return startSellVipGroup(ctx);});
 bot.action('market:cancel',async ctx=>{sessions.delete(ctx.from.id);await ctx.answerCbQuery('Dibatalkan');return showVipMarket(ctx);});
 bot.action(/^market:item:([0-9a-f-]+)$/i,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');return showVipListing(ctx,ctx.match[1]);});
 bot.action(/^market:purchase:([0-9a-f-]+)$/i,async ctx=>{await ctx.answerCbQuery('Membuat pembayaran...');return createVipGroupPayment(ctx,ctx.match[1]);});
 bot.action('withdraw:cancel',async ctx=>{sessions.delete(ctx.from.id);await ctx.answerCbQuery('Dibatalkan');return showWithdraw(ctx);});
 bot.action('withdraw:add',async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');return ctx.reply('Pilih jenis rekening:',Markup.inlineKeyboard([[btn('Bank','withdraw:type:bank'),btn('E-Wallet','withdraw:type:ewallet')],[btn('Batal','menu:withdraw')]]));});
 bot.action(/^withdraw:type:(bank|ewallet)$/,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');sessions.set(ctx.from.id,{flow:'withdraw_add',step:'provider',data:{payout_type:ctx.match[1]}});return ctx.reply(ctx.match[1]==='bank'?'Masukkan nama bank:':'Masukkan jenis e-wallet:');});
 bot.action('withdraw:save',async ctx=>{const s=sessions.get(ctx.from.id);if(!s||s.flow!=='withdraw_add'||s.step!=='confirm')return ctx.answerCbQuery('Sesi tidak ditemukan');const {error}=await db.from('withdrawal_accounts').insert({telegram_id:ctx.from.id,payout_type:s.data.payout_type,provider_name:s.data.provider_name,account_number:s.data.account_number,account_name:s.data.account_name});if(error)throw error;sessions.delete(ctx.from.id);await ctx.answerCbQuery('Rekening disimpan');return showWithdraw(ctx);});
 bot.action('withdraw:editpending',async ctx=>{const s=sessions.get(ctx.from.id);if(!s||s.flow!=='withdraw_add')return ctx.answerCbQuery('Sesi tidak ditemukan');await ctx.answerCbQuery('⏳ Memproses...');return ctx.reply('Pilih data yang ingin diedit:',Markup.inlineKeyboard([[btn('Provider','withdraw:pendingfield:provider_name')],[btn('Nomor','withdraw:pendingfield:account_number')],[btn('Nama','withdraw:pendingfield:account_name')],[btn('Kembali','withdraw:save')]]));});
 bot.action(/^withdraw:pendingfield:(provider_name|account_number|account_name)$/,async ctx=>{const s=sessions.get(ctx.from.id);if(!s||s.flow!=='withdraw_add')return ctx.answerCbQuery('Sesi tidak ditemukan');s.step='pending_edit';s.field=ctx.match[1];await ctx.answerCbQuery('⏳ Memproses...');return ctx.reply('Masukkan nilai baru:',Markup.inlineKeyboard([[btn('Batal','withdraw:cancel')]]));});
 bot.action('withdraw:submit',async ctx=>{const s=sessions.get(ctx.from.id);if(!s||s.flow!=='withdraw_confirm')return ctx.answerCbQuery('Sesi tidak ditemukan');await ctx.answerCbQuery('Mengajukan withdraw...');return submitWithdrawal(ctx,s.accountId,s.amount);});
 bot.action('withdraw:saveedit',async ctx=>{const s=sessions.get(ctx.from.id);if(!s||s.flow!=='withdraw_edit'||s.step!=='confirm')return ctx.answerCbQuery('Sesi tidak ditemukan');const {error}=await db.from('withdrawal_accounts').update(s.pendingPatch||{}).eq('id',s.accountId).eq('telegram_id',ctx.from.id);if(error)throw error;sessions.delete(ctx.from.id);await ctx.answerCbQuery('Perubahan disimpan');return showWithdrawAccount(ctx,s.accountId);});
 bot.action('withdraw:editagain',async ctx=>{const s=sessions.get(ctx.from.id);if(!s||s.flow!=='withdraw_edit')return ctx.answerCbQuery('Sesi tidak ditemukan');await ctx.answerCbQuery('⏳ Memproses...');return ctx.reply('Pilih data yang ingin diedit:',Markup.inlineKeyboard([[btn('Provider','withdraw:editfield:'+s.accountId+':provider_name')],[btn('Nomor','withdraw:editfield:'+s.accountId+':account_number')],[btn('Nama','withdraw:editfield:'+s.accountId+':account_name')],[btn('Batal','withdraw:cancel')]]));});
 bot.action(/^withdraw:account:([0-9a-f-]+)$/i,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');return showWithdrawAccount(ctx,ctx.match[1]);});
 bot.action(/^withdraw:edit:([0-9a-f-]+)$/i,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');return ctx.reply('Pilih data yang diedit:',Markup.inlineKeyboard([[btn('Bank / e-wallet','withdraw:editfield:'+ctx.match[1]+':provider_name')],[btn('Nomor','withdraw:editfield:'+ctx.match[1]+':account_number')],[btn('Nama pemilik','withdraw:editfield:'+ctx.match[1]+':account_name')],[btn('Kembali','withdraw:account:'+ctx.match[1])]]));});
 bot.action(/^withdraw:editfield:([0-9a-f-]+):(provider_name|account_number|account_name)$/i,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');sessions.set(ctx.from.id,{flow:'withdraw_edit',accountId:ctx.match[1],field:ctx.match[2]});return ctx.reply('Masukkan data baru:',Markup.inlineKeyboard([[btn('Batal','withdraw:cancel')]]));});
 bot.action(/^withdraw:delete:([0-9a-f-]+)$/i,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');const {error}=await db.from('withdrawal_accounts').delete().eq('id',ctx.match[1]).eq('telegram_id',ctx.from.id);if(error)throw error;return showWithdraw(ctx);});
 bot.action(/^withdraw:amount:([0-9a-f-]+)$/i,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');sessions.set(ctx.from.id,{flow:'withdraw_amount',accountId:ctx.match[1]});return ctx.reply('Masukkan nominal withdraw Rp50.000–Rp100.000.',Markup.inlineKeyboard([[btn('Batal','withdraw:cancel')]]));});
 bot.action('withdraw:history',async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');const {data,error}=await db.from('withdrawal_requests').select('gross_amount,net_amount,status,admin_reason,created_at').eq('telegram_id',ctx.from.id).order('created_at',{ascending:false}).limit(10);if(error)throw error;return ctx.reply('RIWAYAT WITHDRAW\n'+((data||[]).map(w=>`${new Date(w.created_at).toLocaleString('id-ID')} · ${money(w.gross_amount)} · ${w.status}${w.admin_reason?' · '+w.admin_reason:''}`).join('\n')||'Belum ada pengajuan.'),Markup.inlineKeyboard([[btn('Kembali','menu:withdraw')]]));});
 bot.action('admin:group_reviews',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const {data,error}=await db.from('vip_group_listings').select('id,title,seller_id,price_amount').eq('status','pending').order('created_at',{ascending:false});if(error)throw error;await ctx.answerCbQuery('⏳ Memproses...');const rows=(data||[]).map(p=>[btn(`${p.title} · ${money(p.price_amount)} · ${p.seller_id}`,'admin:groupreview:'+p.id)]);rows.push([btn('Kembali','admin:back')]);return ctx.reply('PENGAJUAN JUAL GROUP VIP',Markup.inlineKeyboard(rows));});
 bot.action(/^admin:groupreview:([0-9a-f-]+)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const p=await result(db.from('vip_group_listings').select('*').eq('id',ctx.match[1]).single());await ctx.answerCbQuery('⏳ Memproses...');return ctx.reply(`Judul: ${p.title}\nDeskripsi: ${p.description}\nHarga: ${money(p.price_amount)}\nPenjual: ${p.seller_id}\nInvite: ${p.invite_url}\nChat ID: ${p.group_chat_id}`,Markup.inlineKeyboard(p.status==='pending'?[[btn('Approve','admin:groupapprove:'+p.id),btn('Reject','admin:groupreject:'+p.id)],[btn('Kembali','admin:group_reviews')]]:[[btn('Ubah judul','admin:groupedit:'+p.id+':title'),btn('Ubah keterangan','admin:groupedit:'+p.id+':description')],[btn('Ubah harga','admin:groupedit:'+p.id+':price'),btn('Ubah batas anggota','admin:groupedit:'+p.id+':max')],[btn('Nonaktifkan','admin:groupdisable:'+p.id)],[btn('Kembali','admin:group_manage')]]));});
 bot.action(/^admin:groupapprove:([0-9a-f-]+)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const current=await result(db.from('vip_group_listings').select('*').eq('id',ctx.match[1]).eq('status','pending').single());try{const me=ctx.botInfo?.id||(await ctx.telegram.getMe()).id;const cm=await ctx.telegram.getChatMember(current.group_chat_id,me);if(!['administrator','creator'].includes(cm.status))return ctx.answerCbQuery('Bot bukan admin di grup tersebut. Penjual harus menambahkan bot admin kembali.',{show_alert:true});}catch(e){return ctx.answerCbQuery('Bot tidak dapat memverifikasi grup. Pastikan bot masih admin.',{show_alert:true});}const p=await result(db.from('vip_group_listings').update({status:'approved',reviewed_by:ctx.from.id,reviewed_at:new Date().toISOString()}).eq('id',ctx.match[1]).eq('status','pending').select('*').maybeSingle());await ctx.answerCbQuery(p?'Disetujui':'Sudah berubah');if(p)await ctx.telegram.sendMessage(p.seller_id,`Jual Group VIP "${p.title}" telah disetujui dan tampil di marketplace.`).catch(()=>{});return ctx.reply(p?'Pengajuan disetujui.':'Pengajuan tidak ditemukan.');});
 bot.action(/^admin:groupreject:([0-9a-f-]+)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');sessions.set(ctx.from.id,{flow:'admin',step:'group_reject_reason',listingId:ctx.match[1]});await ctx.answerCbQuery('⏳ Memproses...');return ctx.reply('Masukkan alasan penolakan untuk penjual:');});
 bot.action(/^admin:groupedit:([0-9a-f-]+):(title|description|price|max)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');sessions.set(ctx.from.id,{flow:'admin',step:'group_edit_'+ctx.match[2],listingId:ctx.match[1]});await ctx.answerCbQuery('⏳ Memproses...');return ctx.reply(({title:'Masukkan judul baru:',description:'Masukkan keterangan baru:',price:'Masukkan harga baru Rp15.000–Rp200.000:',max:'Masukkan maksimal anggota baru (0 = tanpa batas):'})[ctx.match[2]],Markup.inlineKeyboard([[btn('Batal','admin:cancel')]]));});
 bot.action(/^admin:groupdisable:([0-9a-f-]+)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const {error}=await db.from('vip_group_listings').update({status:'disabled'}).eq('id',ctx.match[1]).in('status',['approved','sold']);if(error)throw error;await ctx.answerCbQuery('Group dinonaktifkan');return ctx.reply('Listing Group VIP dinonaktifkan.');});
 bot.action('admin:withdrawals',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const {data,error}=await db.from('withdrawal_requests').select('id,telegram_id,net_amount,status').in('status',['pending','processing']).order('created_at');if(error)throw error;await ctx.answerCbQuery('⏳ Memproses...');const rows=(data||[]).map(w=>[btn(`${w.status} · ${w.telegram_id} · ${money(w.net_amount)}`,'admin:withdraw:'+w.id)]);rows.push([btn('Kembali','admin:back')]);return ctx.reply('PENGAJUAN WITHDRAW',Markup.inlineKeyboard(rows));});
 bot.action(/^admin:withdraw:([0-9a-f-]+)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const w=await result(db.from('withdrawal_requests').select('*').eq('id',ctx.match[1]).single());await ctx.answerCbQuery('⏳ Memproses...');return ctx.reply(`Member: ${w.telegram_id}\nGross: ${money(w.gross_amount)}\nFee: ${money(w.fee_amount)}\nNet: ${money(w.net_amount)}\nTujuan: ${w.provider_name||'-'} · ${w.account_number||'-'}\nAtas nama: ${w.account_name||'-'}\nJenis: ${w.payout_type||'-'}\nStatus: ${w.status}`,Markup.inlineKeyboard([[btn('Proses','admin:withdrawprocess:'+w.id),btn('Approve','admin:withdrawapprove:'+w.id)],[btn('Reject','admin:withdrawreject:'+w.id)],[btn('Kembali','admin:withdrawals')]]));});
 bot.action(/^admin:withdrawprocess:([0-9a-f-]+)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const r=await result(db.rpc('review_withdrawal',{p_id:ctx.match[1],p_admin_id:ctx.from.id,p_action:'processing',p_reason:'Transfer manual sedang diproses'}));await ctx.answerCbQuery(r?.ok?'Diproses':'Gagal');return ctx.reply(r?.ok?'Status menjadi PROSES. Lakukan transfer manual lalu tekan Approve.':'Tidak dapat memproses.');});
 bot.action(/^admin:withdrawapprove:([0-9a-f-]+)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const r=await result(db.rpc('review_withdrawal',{p_id:ctx.match[1],p_admin_id:ctx.from.id,p_action:'approved',p_reason:'Transfer manual telah dilakukan'}));if(!r?.ok)return ctx.answerCbQuery('Gagal approve');const w=await result(db.from('withdrawal_requests').select('telegram_id,net_amount').eq('id',ctx.match[1]).single());await ctx.telegram.sendMessage(w.telegram_id,`Withdraw berhasil. Dana ${money(w.net_amount)} telah ditransfer.`).catch(()=>{});await ctx.answerCbQuery('Approved');return ctx.reply('Withdraw disetujui.');});
 bot.action(/^admin:withdrawreject:([0-9a-f-]+)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');sessions.set(ctx.from.id,{flow:'admin',step:'withdraw_reject_reason',withdrawalId:ctx.match[1]});await ctx.answerCbQuery('⏳ Memproses...');return ctx.reply('Masukkan alasan penolakan. Saldo akan dikembalikan otomatis:');});
bot.action('admin:group_add',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');await ctx.answerCbQuery('⏳ Memproses...');return startSellVipGroup(ctx);});
 bot.action('admin:group_manage',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const {data,error}=await db.from('vip_group_listings').select('id,title,status,price_amount,member_count,max_members').order('created_at',{ascending:false}).limit(30);if(error)throw error;await ctx.answerCbQuery('⏳ Memproses...');const rows=(data||[]).map(p=>[btn(`${p.title} · ${p.status} · ${money(p.price_amount)}`,'admin:groupreview:'+p.id)]);rows.push([btn('Kembali','admin:vip')]);return ctx.reply('KELOLA MARKETPLACE GROUP VIP',Markup.inlineKeyboard(rows));});
 bot.action('admin:vip',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply('PENGATURAN VIP & GROUP VIP\nVIP Pass mengatur kuota akses All Link. Group VIP adalah marketplace undangan grup/channel.',Markup.inlineKeyboard([[btn('Paket VIP Pass · kuota link','admin:vip:packages')],[btn('Tambah Group VIP','admin:group_add')],[btn('Kelola Group VIP','admin:group_manage')],[btn('Review jualan member','admin:group_reviews')],[btn('Produk VIP lama','admin:vip:list')],[btn('Kembali','admin:back')]]));});
 bot.action('admin:vip:packages',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const {data}=await db.from('vip_packages').select('id,title,duration_days,unlocks_per_day,price_amount,is_active').order('duration_days');await ctx.answerCbQuery('⏳ Memproses...');const rows=(data||[]).map(p=>[btn(`${p.title} · ${p.duration_days*Number(p.unlocks_per_day||10)} link · Rp${Number(p.price_amount).toLocaleString('id-ID')} · ${p.is_active?'aktif':'nonaktif'}`,'admin:vippkg:'+p.id)]);rows.push([btn('Tambah paket VIP baru','admin:vip:addpackage')],[btn('Kembali','admin:vip')]);await ctx.reply('Atur harga, kuota per hari, durasi, dan aktifkan paket VIP Pass.',Markup.inlineKeyboard(rows));});
 bot.action(/^admin:vippkg:([0-9a-f-]+)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const p=await result(db.from('vip_packages').select('*').eq('id',ctx.match[1]).single());await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply(`${p.title}\nDurasi: ${p.duration_days} hari\nKuota per hari: ${Number(p.unlocks_per_day||10)}\nKuota total: ${p.duration_days*Number(p.unlocks_per_day||10)} link\nHarga: Rp${Number(p.price_amount).toLocaleString('id-ID')}\nStatus: ${p.is_active?'Aktif':'Nonaktif'}`,Markup.inlineKeyboard([[btn('Ubah harga','admin:vippkgprice:'+p.id),btn('Ubah kuota/hari','admin:vippkgquota:'+p.id)],[btn(p.is_active?'Nonaktifkan':'Aktifkan','admin:vippkgtoggle:'+p.id)],[btn('Kembali','admin:vip:packages')]]));});
 bot.action(/^admin:vippkgquota:([0-9a-f-]+)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');sessions.set(ctx.from.id,{flow:'admin',step:'vip_package_quota',packageId:ctx.match[1]});await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply('Masukkan kuota membuka link per hari (1–1000).',Markup.inlineKeyboard([[btn('Batal','admin:cancel')]]));});
 bot.action('admin:vip:addpackage',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');sessions.set(ctx.from.id,{flow:'admin',step:'vip_package_title',package:{}});await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply('Masukkan judul paket VIP baru:',Markup.inlineKeyboard([[btn('Batal','admin:cancel')]]));});
 bot.action(/^admin:vippkgprice:([0-9a-f-]+)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');sessions.set(ctx.from.id,{flow:'admin',step:'vip_package_price',packageId:ctx.match[1]});await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply('Masukkan harga paket VIP dalam rupiah (minimal Rp2.000):');});
 bot.action(/^admin:vippkgtoggle:([0-9a-f-]+)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const p=await result(db.from('vip_packages').select('is_active,price_amount').eq('id',ctx.match[1]).single());if(!p.is_active&&Number(p.price_amount)<2000)return ctx.answerCbQuery('Atur harga minimal Rp2.000 dahulu.',{show_alert:true});const {error}=await db.from('vip_packages').update({is_active:!p.is_active}).eq('id',ctx.match[1]);if(error)throw error;await ctx.answerCbQuery('Status paket diubah');return ctx.reply('Status paket VIP diperbarui.');});
 bot.action('admin:vip:add',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');sessions.set(ctx.from.id,{flow:'admin',step:'vip_product_title',product:{}});await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply('Masukkan judul produk VIP:');});
 bot.action('admin:vip:list',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const {data}=await db.from('vip_products').select('id,title,price_amount,member_count,is_active').order('created_at',{ascending:false});await ctx.answerCbQuery('⏳ Memproses...');const rows=(data||[]).map(p=>[btn(`${p.title} · Rp${p.price_amount} · ${p.is_active?'aktif':'nonaktif'}`,'admin:vipproduct:'+p.id)]);await ctx.reply('Pilih produk untuk edit/nonaktifkan:',Markup.inlineKeyboard(rows.length?rows:[[btn('Belum ada produk','admin:vip')]]));});
 bot.action(/^admin:vipproduct:([0-9a-f-]+)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const p=await result(db.from('vip_products').select('*').eq('id',ctx.match[1]).single());await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply(`${p.title}\n${p.description}\nHarga: Rp${p.price_amount}\nMember: ${p.member_count}\nStatus: ${p.is_active?'aktif':'nonaktif'}\nLink: ${p.destination_url}`,Markup.inlineKeyboard([[btn('Edit judul','admin:vipedit:'+p.id+':title'),btn('Edit deskripsi','admin:vipedit:'+p.id+':description')],[btn('Edit link','admin:vipedit:'+p.id+':url'),btn('Edit harga','admin:vipedit:'+p.id+':price')],[btn(p.is_active?'Nonaktifkan':'Aktifkan','admin:viptoggle:'+p.id)]]));});
 bot.action(/^admin:vipedit:([0-9a-f-]+):(title|description|url|price)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');sessions.set(ctx.from.id,{flow:'admin',step:'vip_product_edit',productId:ctx.match[1],field:ctx.match[2]});await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply('Kirim nilai baru untuk '+ctx.match[2]+':');});
 bot.action(/^admin:viptoggle:([0-9a-f-]+)$/i,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const p=await result(db.from('vip_products').select('is_active').eq('id',ctx.match[1]).single());const {error}=await db.from('vip_products').update({is_active:!p.is_active}).eq('id',ctx.match[1]);if(error)throw error;await ctx.answerCbQuery('Status produk diubah');await ctx.reply('Status produk VIP berhasil diubah.');});
 bot.action('admin:join',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');await ctx.answerCbQuery('⏳ Memproses...');const st=await getSettings();const chats=Array.isArray(st.required_chat_ids)?st.required_chat_ids:cfg.requiredChats;const buttons=Array.isArray(st.join_buttons)?st.join_buttons:[];await ctx.reply(`⚙️ PENGATURAN JOIN\n\n📌 Group/Channel wajib join saat ini: ${chats.length?chats.join(', '):'BELUM DIATUR'}\n🔘 Tombol join: ${buttons.length} terpasang\n📝 Teks verifikasi: ${st.join_required_text?'Sudah diatur':'Belum diatur'}\n🏠 Teks dashboard: ${st.welcome_text?'Sudah diatur':'Belum diatur'}`,Markup.inlineKeyboard([[btn('Periksa status & error','admin:diagnostics')],[btn('Atur Group/Channel wajib join','admin:joinchats')],[btn('Atur Tombol Join','admin:joinbuttons')],[btn('Atur Teks verifikasi','admin:jointext')],[btn('Atur Teks dashboard','admin:welcome')],[btn('Kembali','admin:back')]]));});
 bot.action('admin:joinchats',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');sessions.set(ctx.from.id,{flow:'admin',step:'join_chats'});await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply('Kirim chat ID atau @username dipisahkan koma. Bot harus admin di chat tersebut. Kirim - untuk menonaktifkan gate.');});
 bot.action('admin:joinbuttons',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');sessions.set(ctx.from.id,{flow:'admin',step:'join_buttons'});await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply('Kirim satu tombol per baris dengan format: Nama tombol | https://t.me/username');});
 bot.action('admin:jointext',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');sessions.set(ctx.from.id,{flow:'admin',step:'join_text'});await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply('Kirim teks verifikasi join yang baru:');});
 bot.action('admin:welcome',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');sessions.set(ctx.from.id,{flow:'admin',step:'welcome_text'});await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply('Kirim teks sambutan dashboard yang baru:');});
 bot.action('admin:diagnostics',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');await ctx.answerCbQuery('Memeriksa konfigurasi...');try{return await ctx.reply(await adminDiagnostics(ctx),Markup.inlineKeyboard([[btn('Periksa ulang','admin:diagnostics')],[btn('Pengaturan Join','admin:join'),btn('Pin & Watermark','admin:branding')],[btn('Panel Admin','admin:back')]]));}catch(e){console.error('admin diagnostics failed',e);return ctx.reply('❌ Diagnostik gagal: '+e.message);}});
 bot.action('admin:spam',async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');await ctx.answerCbQuery('⏳ Memuat laporan...');const {data,error}=await db.from('spam_reports').select('id,telegram_id,reason,sample,severity,created_at,members(username,first_name)').order('created_at',{ascending:false}).limit(30);if(error)throw error;const body=(data||[]).map((x,i)=>`${i+1}. ${x.members?.first_name||'Member'} ${x.members?.username?'(@'+x.members.username+')':''}\n   ID: ${x.telegram_id} · Level: ${x.severity}/5\n   ${x.reason} · ${x.sample||'-'}\n   ${new Date(x.created_at).toLocaleString('id-ID')}`).join('\n\n');return ctx.reply(`🚨 DAFTAR SPAM TERBARU (${(data||[]).length})\n\n${body||'Belum ada laporan spam.'}`,Markup.inlineKeyboard([[btn('Diagnostik Bot','admin:diagnostics')],[btn('Kembali','admin:back')]]));});
 bot.action(/^admin:memberlinks:(\d+)$/,async ctx=>{if(!ADMIN(ctx.from.id))return ctx.answerCbQuery('Admin saja');const id=Number(ctx.match[1]);const {data}=await db.from('links').select('*').eq('owner_id',id);await ctx.answerCbQuery('⏳ Memproses...');await ctx.reply((data||[]).map(l=>`${l.title}\nJenis: ${l.content_type}\nID: ${l.id}\nKonten: ${JSON.stringify(l.content).slice(0,300)}`).join('\n\n')||'Member belum memiliki link.');});
 bot.action(/^links:page:(\d+)$/,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');if(await requireMember(ctx))await showPublicLinks(ctx,Number(ctx.match[1]));});
 bot.action(/^top:page:(\d+)$/,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');if(await requireMember(ctx))await showTopLinks(ctx,Number(ctx.match[1]));});
 bot.action(/^mylinks:page:(\d+)$/,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');if(await requireMember(ctx))await showUserLinks(ctx,Number(ctx.match[1]));});
 bot.action(/^donate:(25|50|75|100|200)$/,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');const stars=Number(ctx.match[1]);const payload=`stars:${ctx.from.id}:${stars}:${Date.now()}`;await ctx.replyWithInvoice({title:`Donasi ${stars} Stars`,description:'Terima kasih telah mendukung bot.',payload,provider_token:'',currency:'XTR',prices:[{label:`${stars} Telegram Stars`,amount:stars}]});});
 bot.on('pre_checkout_query',async ctx=>{const p=ctx.update.pre_checkout_query.invoice_payload||'';const m=p.match(/^stars:(\d+):(25|50|75|100|200):/);if(!m||Number(m[1])!==Number(ctx.from.id))return ctx.answerPreCheckoutQuery(false,'Data donasi tidak valid.');return ctx.answerPreCheckoutQuery(true);});
 bot.on('message',async ctx=>{const sp=ctx.message.successful_payment;if(!sp)return;const match=String(sp.invoice_payload||'').match(/^stars:(\d+):(25|50|75|100|200):/);if(!match||Number(match[1])!==Number(ctx.from.id))return;const stars=Number(match[2]);const {error}=await db.from('donations').insert({telegram_id:ctx.from.id,stars,telegram_payment_charge_id:sp.telegram_payment_charge_id,provider_payment_charge_id:sp.provider_payment_charge_id||null,status:'paid',paid_at:new Date().toISOString()});if(error)console.error('Stars donation record failed',error.message);await ctx.reply('Terima kasih banyak sudah support bot! Jangan lupa share dan bantu support lagi.');});
 bot.action(/^vip:product:([0-9a-f-]+)$/i,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');if(!await requireMember(ctx))return;const p=await result(db.from('vip_products').select('*').eq('id',ctx.match[1]).eq('is_active',true).single());await ctx.reply(`${p.title}\n\n${p.description||'Tidak ada deskripsi.'}\n\nHarga: Rp${Number(p.price_amount).toLocaleString('id-ID')}\nMember: ${p.member_count||'New'}`,Markup.inlineKeyboard([[btn('Bayar sekarang','vip:productpay:'+p.id)],[btn('Kembali','menu:vip')]]));});
 bot.action(/^vip:productpay:([0-9a-f-]+)$/i,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');if(!await requireMember(ctx))return;await createVipProductPayment(ctx,ctx.match[1]);});
 bot.action(/^vip:buy:([0-9a-f-]+)$/i,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');if(!await requireMember(ctx))return;await createVipPayment(ctx,ctx.match[1]);});
 bot.action(/^pay:cancel:(.+)$/,async ctx=>{await ctx.answerCbQuery('⏳ Memproses...');const orderId=ctx.match[1];if(orderId.startsWith('UNL-')){const {error}=await db.from('unlock_orders').update({status:'expired'}).eq('order_id',orderId).eq('telegram_id',ctx.from.id).eq('status','pending');if(error)throw error;}else{const {error}=await db.from('payments').update({status:'expired'}).eq('order_id',orderId).eq('telegram_id',ctx.from.id).eq('status','pending');if(error)throw error;}return ctx.reply('Pembayaran dibatalkan. Jika sudah membayar, hubungi admin dan sertakan Order ID: '+orderId,Markup.inlineKeyboard([[btn('Kembali ke dashboard','menu:home')]]));});
 bot.action(/^pay:check:(.+)$/,async ctx=>{await ctx.answerCbQuery('Memeriksa pembayaran...');const orderId=ctx.match[1];if(orderId.startsWith('UNL-')){const u=await result(db.from('unlock_orders').select('*').eq('order_id',orderId).maybeSingle());if(!u||Number(u.telegram_id)!==Number(ctx.from.id))return ctx.reply('Transaksi tidak ditemukan.');if(u.status==='paid'){if(u.delivered_at)return ctx.reply('✅ Pembayaran sudah berhasil dan konten sebelumnya sudah dikirim.');const l=await result(db.from('links').select('*').eq('id',u.link_id).maybeSingle());if(!l)return ctx.reply('Pembayaran berhasil, tetapi link sudah tidak tersedia. Hubungi admin.');return deliverPaidUnlockOnce(ctx,orderId,l);}try{const status=await cashi.checkStatus(orderId);if(String(status.status).toUpperCase()==='SETTLED'){const settled=await settleUnlockPayment(orderId,status);if(settled.ok){const l=await result(db.from('links').select('*').eq('id',u.link_id).maybeSingle());if(l)return deliverPaidUnlockOnce(ctx,orderId,l);return;}if(settled.mismatch)return ctx.reply('Nominal pembayaran tidak cocok. Hubungi admin.');}return ctx.reply(`Status pembayaran: ${status.status||'belum dibayar'}.`);}catch(e){console.error('Unlock Cashi status check failed',e);return ctx.reply('Belum dapat memeriksa pembayaran. Coba lagi.');}}const p=await result(db.from('payments').select('telegram_id,status,product_type,product_id').eq('order_id',orderId).maybeSingle());if(!p||Number(p.telegram_id)!==Number(ctx.from.id))return ctx.reply('Transaksi tidak ditemukan.');if(p.status==='paid'){if(p.product_type==='vip_product'){const prod=await result(db.from('vip_products').select('title,destination_url').eq('id',p.product_id).maybeSingle());return ctx.reply(`Pembayaran sudah terverifikasi.\n${prod?.title||'Produk VIP'}\nAkses: ${prod?.destination_url||'-'}`);}if(p.product_type==='vip_group')return sendVipGroupInvite(ctx,p.product_id);return ctx.reply('Pembayaran sudah terverifikasi. VIP Anda aktif.');}try{const status=await cashi.checkStatus(orderId);if(String(status.status).toUpperCase()==='SETTLED'){const settled=await settleVipPayment(orderId,status,ctx);if(settled.ok){if(p.product_type==='vip_product'){const prod=await result(db.from('vip_products').select('title,destination_url').eq('id',p.product_id).maybeSingle());return ctx.reply(`Pembayaran berhasil.\n${prod?.title||'Produk VIP'}\nAkses: ${prod?.destination_url||'-'}`);}if(p.product_type==='vip_group')return sendVipGroupInvite(ctx,p.product_id);return ctx.reply('Pembayaran berhasil diverifikasi. VIP sudah aktif.');}if(settled.mismatch)return ctx.reply('Nominal transaksi tidak cocok. Hubungi admin dengan order ID: '+orderId);if(['listing_full','listing_unavailable'].includes(settled.reason))return ctx.reply('Pembayaran terdeteksi, tetapi Group VIP sudah penuh/tidak tersedia saat pembayaran diproses. Hubungi admin untuk pengembalian dana manual. Order: '+orderId);}return ctx.reply(`Status pembayaran: ${status.status||'belum dibayar'}.`);}catch(e){console.error('Cashi status check failed',e);return ctx.reply('Belum dapat memeriksa pembayaran. Coba lagi beberapa saat.');}});
}
module.exports={register,ADMIN,sessions,settleVipPayment,settleUnlockPayment,deliverLink};
