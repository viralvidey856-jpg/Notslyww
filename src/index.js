const {Telegraf}=require('telegraf');
const http=require('http');
const cfg=require('./config');
const {register,settleVipPayment,settleUnlockPayment,deliverLink}=require('./handlers');
const {db,recordBotError}=require('./db');
const cashi=require('./cashi');
const bot=new Telegraf(cfg.token,{handlerTimeout:90000});
register(bot);
bot.catch(async(error,ctx)=>{
  console.error('Unhandled Telegram update error:',error);
  await recordBotError('telegram_update',error,{updateType:ctx?.updateType,fromId:ctx?.from?.id,chatId:ctx?.chat?.id}).catch(()=>{});
  if(ctx?.callbackQuery) await ctx.answerCbQuery('Terjadi error. Admin sudah dapat log-nya.').catch(()=>{});
});
process.on('unhandledRejection',(error)=>{console.error('Unhandled promise rejection:',error);recordBotError('unhandled_rejection',error).catch(()=>{});});
process.on('uncaughtException',(error)=>{console.error('Uncaught exception:',error);recordBotError('uncaught_exception',error).finally(()=>process.exit(1));});

bot.telegram.setMyCommands([
  {command:'start',description:'Mulai dan buka menu bot'},
  {command:'vip',description:'Lihat Group/Channel VIP yang tersedia'},
  {command:'id',description:'Lihat Telegram ID Anda'}
]).catch(error=>console.error('Telegram command menu setup failed:',error.message));
bot.on('my_chat_member',async ctx=>{try{const chat=ctx.chat;const status=ctx.update.my_chat_member.new_chat_member.status;const enabled=['administrator','creator'].includes(status);if(['group','supergroup','channel'].includes(chat.type)){await db.from('broadcast_chats').upsert({chat_id:chat.id,chat_type:chat.type,title:chat.title||'',username:chat.username||null,is_enabled:enabled},{onConflict:'chat_id'});}}catch(e){console.error('chat registration failed',e.message);}});
bot.on('chat_member',async ctx=>{
 try{
  const upd=ctx.update.chat_member;const chat=ctx.chat;const user=upd.new_chat_member.user;
  const oldStatus=upd.old_chat_member.status,newStatus=upd.new_chat_member.status;
  const isIn=(m)=>['member','administrator','creator'].includes(m.status)||(m.status==='restricted'&&m.is_member);const joined=isIn(upd.new_chat_member)&&!isIn(upd.old_chat_member);
  if(!joined)return;
  const {data:listings}=await db.from('vip_group_listings').select('id,title').eq('group_chat_id',chat.id);
  for(const listing of listings||[]){
   const {data:access}=await db.from('vip_group_access_messages').select('*').eq('listing_id',listing.id).eq('buyer_id',user.id).is('joined_at',null).maybeSingle();
   if(!access)continue;
   await bot.telegram.deleteMessage(access.private_chat_id,access.message_id).catch(()=>{});
   await db.from('vip_group_access_messages').update({joined_at:new Date().toISOString()}).eq('id',access.id);
   const {data:current}=await db.from('vip_group_listings').select('member_count,reserved_count,max_members').eq('id',listing.id).maybeSingle();
   if(current){
    const members=Number(current.member_count||0)+1,reserved=Math.max(0,Number(current.reserved_count||0)-1);
    await db.from('vip_group_listings').update({member_count:members,reserved_count:reserved,status:(current.max_members>0&&members+reserved>=current.max_members)?'sold':'approved'}).eq('id',listing.id);
   }
   await bot.telegram.sendMessage(user.id,`🎉 Berhasil bergabung dengan Group VIP ${listing.title}!`).catch(()=>{});
  }
 }catch(e){console.error('VIP group join tracking failed',e.message);}
});
bot.catch((err,ctx)=>{console.error('Telegram handler error',ctx?.update?.update_id,err);});
const server=http.createServer(async(req,res)=>{
  if(req.method==='GET'&&req.url==='/health'){res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({ok:true,service:'telegram-subunlock-bot'}));}
  if(req.method!=='POST'||req.url.split('?')[0]!=='/webhook/cashi'){res.writeHead(404);return res.end('Not found');}
  const chunks=[];let size=0;
  req.on('data',chunk=>{size+=chunk.length;if(size>1024*1024){res.writeHead(413);res.end('Payload too large');req.destroy();return;}chunks.push(chunk);});
  req.on('end',async()=>{
    const raw=Buffer.concat(chunks);const signature=req.headers['x-gateway-signature'];
    if(!cashi.verifySignature(raw,signature)){res.writeHead(401);return res.end('Invalid signature');}
    let payload;try{payload=JSON.parse(raw.toString('utf8'));}catch{res.writeHead(400);return res.end('Invalid JSON');}
    try{
      if(payload.event==='PAYMENT_SETTLED'&&String(payload.data?.status||'').toUpperCase()==='SETTLED'){
        const orderId=String(payload.data.order_id||'');if(!orderId){res.writeHead(400);return res.end('Missing order_id');}
        if(orderId.startsWith('UNL-')){
          const settled=await settleUnlockPayment(orderId,payload.data);
          if(settled.mismatch){res.writeHead(422);return res.end('Amount mismatch');}
          if(settled.ok){
            const claim=await db.rpc('claim_unlock_delivery',{p_order_id:orderId});if(claim.error)throw claim.error;
            if(claim.data?.ok){
              try{
                const link=await db.from('links').select('*').eq('id',settled.link_id).maybeSingle();
                if(link.data){
                  const chatId=settled.telegram_id;
                  const fakeCtx={chat:{id:chatId},reply:(...args)=>bot.telegram.sendMessage(chatId,...args),replyWithPhoto:(...args)=>bot.telegram.sendPhoto(chatId,...args),replyWithVideo:(...args)=>bot.telegram.sendVideo(chatId,...args),replyWithDocument:(...args)=>bot.telegram.sendDocument(chatId,...args)};
                  await bot.telegram.sendMessage(chatId,'✅ Pembayaran langsung berhasil. Konten akan dikirim sekarang.');
                  await deliverLink(fakeCtx,link.data);
                  const marked=await db.rpc('mark_unlock_delivered',{p_order_id:orderId});if(marked.error)throw marked.error;
                }else await db.rpc('release_unlock_delivery',{p_order_id:orderId});
              }catch(deliveryError){await db.rpc('release_unlock_delivery',{p_order_id:orderId});throw deliveryError;}
            }
          }
        }else{
          const settled=await settleVipPayment(orderId,payload.data);
          if(settled.mismatch){res.writeHead(422);return res.end('Amount mismatch');}
          if(['listing_full','listing_unavailable'].includes(settled.reason)){const p=await db.from('payments').select('telegram_id').eq('order_id',orderId).maybeSingle();if(p.data)await bot.telegram.sendMessage(p.data.telegram_id,'Pembayaran berhasil masuk, tetapi slot Group VIP sudah penuh saat verifikasi. Silakan hubungi admin untuk pengembalian dana. Order: '+orderId).catch(()=>{});}else if(settled.ok){const p=await db.from('payments').select('telegram_id,product_type,product_id').eq('order_id',orderId).maybeSingle();if(p.data){if(p.data.product_type==='vip_product'){const prod=await db.from('vip_products').select('title,destination_url').eq('id',p.data.product_id).maybeSingle();await bot.telegram.sendMessage(p.data.telegram_id,`Pembayaran Cashi berhasil.\n${prod.data?.title||'Produk VIP'}\nAkses: ${prod.data?.destination_url||'-'}`).catch(()=>{});}else if(p.data.product_type==='vip_group'){const listing=await db.from('vip_group_listings').select('*').eq('id',p.data.product_id).maybeSingle();if(listing.data){const sent=await bot.telegram.sendMessage(p.data.telegram_id,`✅ Pembayaran Group VIP berhasil!\n${listing.data.title}\nSilakan bergabung melalui tombol di bawah. Pesan undangan akan dihapus setelah bot mendeteksi Anda sudah bergabung.`,{reply_markup:{inline_keyboard:[[{text:'👥 Gabung Group VIP',url:listing.data.invite_url}],[{text:'🏠 Dashboard',callback_data:'menu:home'}]]}});await db.from('vip_group_access_messages').upsert({listing_id:listing.data.id,buyer_id:p.data.telegram_id,private_chat_id:p.data.telegram_id,message_id:sent.message_id},{onConflict:'listing_id,buyer_id'});await bot.telegram.sendMessage(listing.data.seller_id,`🎉 Group VIP "${listing.data.title}" berhasil terjual. Saldo hasil penjualan 80% sudah ditambahkan ke wallet Anda.`).catch(()=>{});}}else await bot.telegram.sendMessage(p.data.telegram_id,'Pembayaran Cashi berhasil diverifikasi. VIP Anda aktif. Kuota VIP ditambahkan sesuai durasi paket.').catch(()=>{});}}
        }
      }
      res.writeHead(200,{'content-type':'text/plain'});res.end('OK');
    }catch(e){console.error('Cashi webhook error',e);res.writeHead(500);res.end('Webhook processing failed');}
  });
});
(async()=>{
  const {error}=await db.from('members').select('telegram_id').limit(1);
  if(error){console.warn('Supabase check failed. Run sql/schema.sql first:',error.message);await recordBotError('startup_supabase_check',error).catch(()=>{});}
  try {
    // Long polling requires exactly one running process for this bot token.
    await bot.launch({allowedUpdates:['message','callback_query','my_chat_member','chat_member','pre_checkout_query']});
  } catch (launchError) {
    if (launchError?.response?.error_code === 409 || /terminated by other getUpdates request/i.test(launchError?.message || '')) {
      console.error('TELEGRAM POLLING CONFLICT (409): another process is already polling this bot token. Stop other Railway replicas/services and any local/VPS bot process. Keep only ONE active replica.');
    } else {
      console.error('Telegram bot launch failed:', launchError);
    }
    process.exitCode = 1;
    server.close();
    return;
  }
  // Expired-link cleanup and scheduled deletion worker for delivered content messages.
  setInterval(async()=>{try{const now=new Date().toISOString();const {error}=await db.from('links').delete().lt('expires_at',now).not('expires_at','is',null);if(error)console.error('expired-link cleanup failed',error.message);const {error:vipError}=await db.from('members').update({status:'regular'}).eq('status','vip').lt('vip_until',now);if(vipError)console.error('VIP expiry cleanup failed',vipError.message);const due=await db.from('scheduled_message_deletions').select('id,chat_id,message_id').is('deleted_at',null).lt('delete_at',now).limit(100);for(const item of due.data||[]){let done=false;try{await bot.telegram.deleteMessage(item.chat_id,item.message_id);done=true;}catch(e){const description=String(e.response?.description||e.message||'').toLowerCase();if(e.response?.error_code===400&&(/message to delete not found|message can't be deleted|message_id_invalid/.test(description)))done=true;else console.error('scheduled message deletion will retry',item.message_id,e.message);}if(done)await db.from('scheduled_message_deletions').update({deleted_at:now}).eq('id',item.id);}

  }catch(e){console.error('periodic cleanup failed',e.message);}},30*1000).unref();
  const port=Number(process.env.PORT||3000);server.listen(port,'0.0.0.0',()=>console.log(`HTTP webhook/health listening on ${port}`));
  console.log('Sub Unlock bot started.');
})().catch((startupError) => {
  console.error('Bot startup failed:', startupError);
  process.exitCode = 1;
  try { bot.stop('STARTUP_ERROR'); } catch {}
  server.close();
});
process.once('SIGINT',()=>{bot.stop('SIGINT');server.close();});
process.once('SIGTERM',()=>{bot.stop('SIGTERM');server.close();});
