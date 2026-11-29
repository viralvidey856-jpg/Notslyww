const crypto = require('crypto');
const cfg = require('./config');

function apiKey() { return cfg.cashiApiKey || cfg.paymentApiKey; }
function createUrl() { return cfg.cashiCreateUrl || cfg.paymentCreateUrl || 'https://cashi.id/api/create-order'; }
function statusUrl() { return cfg.cashiStatusUrl || cfg.paymentStatusUrl || 'https://cashi.id/api/check-status'; }
async function request(url, options={}) {
  const response = await fetch(url, { ...options, headers: { 'x-api-key': apiKey(), 'content-type':'application/json', ...(options.headers||{}) } });
  const body = await response.json().catch(()=>({}));
  if (!response.ok || body.success === false) throw new Error(body.message || `Cashi HTTP ${response.status}`);
  return body;
}
async function createOrder({ amount, orderId, channel }) {
  if (!apiKey()) throw new Error('CASHI_API_KEY belum dikonfigurasi.');
  if (!Number.isInteger(Number(amount)) || amount < 2000 || amount > 10000000) throw new Error('Nominal Cashi harus Rp2.000–Rp10.000.000.');
  const payload={amount:Number(amount),order_id:String(orderId)};
  if(channel) payload.kode_channel=channel;
  return request(createUrl(),{method:'POST',body:JSON.stringify(payload)});
}
async function checkStatus(orderId) {
  if (!apiKey()) throw new Error('CASHI_API_KEY belum dikonfigurasi.');
  const base=statusUrl().replace(/\/$/,'');
  return request(`${base}/${encodeURIComponent(orderId)}`,{method:'GET',headers:{}});
}
function verifySignature(rawBody, signature) {
  if (!cfg.cashiSecretKey && !cfg.paymentCallbackSecret) return false;
  if (!signature) return false;
  const secret=cfg.cashiSecretKey || cfg.paymentCallbackSecret;
  const expected=crypto.createHmac('sha256',secret).update(rawBody).digest();
  let supplied;
  try { supplied=Buffer.from(signature,'hex'); } catch { return false; }
  return supplied.length===expected.length && crypto.timingSafeEqual(supplied,expected);
}
module.exports={createOrder,checkStatus,verifySignature};
