const {Telegraf}=require('telegraf');
const http=require('http');
const cfg=require('./config');
const {register,settleVipPayment}=require('./handlers');
const {db}=require('./db');
const cashi=require('./cashi');
const bot=new Telegraf(cfg.token,{handlerTimeout:90000});
register(bot);
bot.on('my_chat_member',async ctx=>{try{const chat=ctx.chat;const status=ctx.update.my_chat_member.new_chat_member.status;const enabled=['administrator','creator'].includes(status);if(['group','supergroup','channel'].includes(chat.type)){await db.from('broadcast_chats').upsert({chat_id:chat.id,chat_type:chat.type,title:chat.title||'',username:chat.username||null,is_enabled:enabled},{onConflict:'chat_id'});}}catch(e){console.error('chat registration failed',e.message);}});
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
        const result=await settleVipPayment(orderId,payload.data);
        if(result.mismatch){res.writeHead(422);return res.end('Amount mismatch');}
        if(result.ok){const p=await db.from('payments').select('telegram_id,product_type,product_id').eq('order_id',orderId).maybeSingle();if(p.data){if(p.data.product_type==='vip_product'){const prod=await db.from('vip_products').select('title,destination_url').eq('id',p.data.product_id).maybeSingle();await bot.telegram.sendMessage(p.data.telegram_id,`Pembayaran Cashi berhasil.\n${prod.data?.title||'Produk VIP'}\nAkses: ${prod.data?.destination_url||'-'}`).catch(()=>{});}else await bot.telegram.sendMessage(p.data.telegram_id,'Pembayaran Cashi berhasil diverifikasi. VIP Anda aktif.').catch(()=>{});}}
      }
      res.writeHead(200,{'content-type':'text/plain'});res.end('OK');
    }catch(e){console.error('Cashi webhook error',e);res.writeHead(500);res.end('Webhook processing failed');}
  });
});
(async()=>{
  const {error}=await db.from('members').select('telegram_id').limit(1);
  if(error) console.warn('Supabase check failed. Run sql/schema.sql first:',error.message);
  await bot.launch();
  // Expired link cleanup: remove expired link rows and their stored Telegram file_id references.
  setInterval(async()=>{try{const now=new Date().toISOString();const {error}=await db.from('links').delete().lt('expires_at',now).not('expires_at','is',null);if(error)console.error('expired-link cleanup failed',error.message);const {error:vipError}=await db.from('members').update({status:'regular'}).eq('status','vip').lt('vip_until',now);if(vipError)console.error('VIP expiry cleanup failed',vipError.message);const due=await db.from('scheduled_message_deletions').select('id,chat_id,message_id').is('deleted_at',null).lt('delete_at',now).limit(100);for(const item of due.data||[]){try{await bot.telegram.deleteMessage(item.chat_id,item.message_id);}catch(e){if(e.response?.error_code!==400)console.error('media deletion failed',e.message);}await db.from('scheduled_message_deletions').update({deleted_at:now}).eq('id',item.id);}}catch(e){console.error('periodic cleanup failed',e.message);}},30*1000).unref();
  const port=Number(process.env.PORT||3000);server.listen(port,'0.0.0.0',()=>console.log(`HTTP webhook/health listening on ${port}`));
  console.log('Sub Unlock bot started.');
})();
process.once('SIGINT',()=>{bot.stop('SIGINT');server.close();});
process.once('SIGTERM',()=>{bot.stop('SIGTERM');server.close();});
