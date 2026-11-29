require('dotenv').config();
const required = ['BOT_TOKEN','SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY'];
for (const key of required) if (!process.env[key]) throw new Error(`Missing environment variable: ${key}`);
module.exports = {
  token: process.env.BOT_TOKEN,
  supabaseUrl: process.env.SUPABASE_URL,
  serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  admins: (process.env.ADMIN_IDS || '').split(',').map(x=>x.trim()).filter(Boolean).map(Number),
  botUsername: (process.env.BOT_USERNAME || '').replace(/^@/, ''),
  requiredChats: (process.env.REQUIRED_CHAT_IDS || '').split(',').map(x=>x.trim()).filter(Boolean),
  paymentProvider: process.env.PAYMENT_PROVIDER || 'cashi',
  paymentApiKey: process.env.PAYMENT_API_KEY || '',
  paymentCreateUrl: process.env.PAYMENT_CREATE_URL || '',
  paymentStatusUrl: process.env.PAYMENT_STATUS_URL || '',
  paymentCallbackSecret: process.env.PAYMENT_CALLBACK_SECRET || '',
  cashiApiKey: process.env.CASHI_API_KEY || process.env.PAYMENT_API_KEY || '',
  cashiSecretKey: process.env.CASHI_SECRET_KEY || process.env.PAYMENT_CALLBACK_SECRET || '',
  cashiCreateUrl: process.env.CASHI_CREATE_URL || 'https://cashi.id/api/create-order',
  cashiStatusUrl: process.env.CASHI_STATUS_URL || 'https://cashi.id/api/check-status',
  cashiChannel: process.env.CASHI_KODE_CHANNEL || ''
};
