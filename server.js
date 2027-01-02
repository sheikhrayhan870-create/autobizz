require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const axios = require('axios');
const { Pool } = require('pg');

const app = express();
app.use(cors());
app.use(express.json());

// Serve static assets (styles.css, app.js, etc.) without auto-serving index.html on '/'
app.use(express.static(path.join(__dirname, 'public'), { index: false }));

function parseCookies(req) {
  const raw = req.headers.cookie || '';
  return raw.split(';').reduce((acc, part) => {
    const idx = part.indexOf('=');
    if (idx === -1) return acc;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k && v) acc[k] = decodeURIComponent(v);
    return acc;
  }, {});
}

function hashPassword(password) {
  return crypto
    .createHash('sha256')
    .update(password + (process.env.AUTH_SECRET || 'autobizz_secret'))
    .digest('hex');
}

function generateOtp() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

// Landing page (Canvas bilingual UI)
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Auth pages
app.get('/register', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'register.html'));
});

app.get('/login', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

// SaaS Dashboard (protected by cookie)
app.get('/dashboard', (req, res) => {
  const cookies = parseCookies(req);
  if (!cookies.autobizz_user) {
    return res.redirect('/login');
  }
  res.sendFile(path.join(__dirname, 'public', 'dashboard.html'));
});

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

const CONVERSATION_CREDIT_COST = Number(process.env.CONVERSATION_CREDIT_COST || 1);

async function saveOAuthSession(key, type, ownerId, payload, ttlMs = 15 * 60 * 1000) {
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  await pool.query(
    `INSERT INTO oauth_sessions (session_key, session_type, owner_id, payload, expires_at)
     VALUES ($1, $2, $3, $4::jsonb, $5)
     ON CONFLICT (session_key)
     DO UPDATE SET payload = EXCLUDED.payload, expires_at = EXCLUDED.expires_at`,
    [key, type, ownerId || null, JSON.stringify(payload), expiresAt]
  );
}

async function consumeOAuthSession(key, expectedType) {
  if (!key) return null;
  const r = await pool.query(
    `DELETE FROM oauth_sessions
     WHERE session_key = $1
       AND session_type = $2
       AND expires_at > now()
     RETURNING owner_id, payload`,
    [key, expectedType]
  );
  return r.rows[0] || null;
}

async function peekOAuthSession(key, expectedType) {
  if (!key) return null;
  const r = await pool.query(
    `SELECT owner_id, payload FROM oauth_sessions
     WHERE session_key = $1
       AND session_type = $2
       AND expires_at > now()
     LIMIT 1`,
    [key, expectedType]
  );
  return r.rows[0] || null;
}

async function requireAuth(req, res, next) {
  const cookies = parseCookies(req);
  const userId = cookies.autobizz_user;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const r = await pool.query(
      'SELECT id, role, is_active FROM users WHERE id = $1 LIMIT 1',
      [userId]
    );
    const user = r.rows[0];
    if (!user || user.is_active === false) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    req.user = user;
    next();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

function requireAdmin(req, res, next) {
  if (!['admin', 'super_admin'].includes(req.user?.role)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  next();
}

function isAdminUser(user) {
  return ['admin', 'super_admin'].includes(user?.role);
}

async function getAuthorizedPage(pageId, user) {
  const r = await pool.query('SELECT * FROM connected_pages WHERE page_id = $1 LIMIT 1', [pageId]);
  const page = r.rows[0];
  if (!page) return { status: 404, error: 'Page not found', page: null };
  if (!isAdminUser(user) && String(page.owner_id || '') !== String(user.id)) {
    return { status: 403, error: 'Forbidden', page: null };
  }
  return { status: 200, error: null, page };
}

function getConversationKey(pageId, senderId) {
  const day = new Date().toISOString().slice(0, 10); // 24h UTC window key
  return `${pageId}:${senderId}:${day}`;
}

function extractOrderData(aiReply) {
  if (!aiReply || typeof aiReply !== 'string') {
    return { cleanReply: '', orderData: null };
  }

  const match = aiReply.match(/\[ORDER_JSON\]([\s\S]*?)\[\/ORDER_JSON\]/i);
  if (!match) {
    return { cleanReply: aiReply.trim(), orderData: null };
  }

  const cleanReply = aiReply.replace(match[0], '').trim();
  const rawJson = match[1]
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    const parsed = JSON.parse(rawJson);
    return { cleanReply, orderData: parsed };
  } catch (err) {
    console.error('Order JSON parse error:', err.message);
    return { cleanReply, orderData: null };
  }
}

// --- Smart Catalog: Server-side delivery zone charge & subtotal ---
function normalizeOrderForDb(orderData, page = null) {
  const items = Array.isArray(orderData.items) ? orderData.items : [];
  const productName =
    items.length > 0
      ? items.map((i) => `${i.name || 'Item'} x${Number(i.qty || 1)}`).join(', ')
      : orderData.product_name || 'Order Item';

  const quantity =
    items.length > 0
      ? items.reduce((sum, i) => sum + Math.max(1, Number(i.qty || 1)), 0)
      : Math.max(1, Number(orderData.quantity || 1));

  const computedSubtotal =
    items.length > 0
      ? items.reduce((sum, i) => sum + Math.max(1, Number(i.qty || 1)) * Number(i.unit_price || 0), 0)
      : Number(orderData.subtotal || 0);

  const deliveryZone = orderData.delivery_zone === 'inside_dhaka' ? 'inside_dhaka' : 'outside_dhaka';
  const insideCharge = Number(page?.inside_dhaka_charge ?? 60);
  const outsideCharge = Number(page?.outside_dhaka_charge ?? 120);
  const deliveryCharge = deliveryZone === 'inside_dhaka' ? insideCharge : outsideCharge;

  const total = computedSubtotal + deliveryCharge;

  return {
    customer_name: String(orderData.customer_name || '').trim(),
    phone: String(orderData.phone || '').trim(),
    address: String(orderData.address || '').trim(),
    product_name: productName,
    quantity,
    subtotal: computedSubtotal,
    delivery_zone: deliveryZone,
    delivery_charge: deliveryCharge,
    total,
    items
  };
}

// --- Smart Catalog: Atomic stock deduction (prevents double-deduct) ---
async function deductStockForOrder(orderId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const oRes = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
    const order = oRes.rows[0];
    if (!order || order.stock_deducted || order.is_cancelled) {
      await client.query('COMMIT');
      return;
    }

    const qty = Math.max(1, Number(order.quantity || 1));
    await client.query(
      `UPDATE products
       SET stock_qty = GREATEST(0, stock_qty - $2)
       WHERE page_id = $1
         AND ($3 ILIKE '%' || name || '%' OR name ILIKE '%' || $3 || '%')`,
      [order.page_id, qty, order.product_name || '']
    );

    await client.query('UPDATE orders SET stock_deducted = TRUE WHERE id = $1', [order.id]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Stock deduction error:', err.message);
  } finally {
    client.release();
  }
}

function buildOrderSummaryMessage(order, orderId) {
  const itemLines =
    order.items.length > 0
      ? order.items
          .map((i) => `• ${i.name || 'Item'} x${Number(i.qty || 1)} — ৳${Number(i.unit_price || 0) * Number(i.qty || 1)}`)
          .join('\n')
      : `• ${order.product_name} — ৳${order.subtotal}`;

  return (
    `আপনার অর্ডারটি গ্রহণ করা হয়েছে! 🎉\n\n` +
    `📦 অর্ডার আইডি: #${orderId}\n` +
    `👤 নাম: ${order.customer_name}\n` +
    `📞 ফোন: ${order.phone}\n` +
    `📍 ঠিকানা: ${order.address}\n\n` +
    `🛍️ প্রোডাক্ট:\n${itemLines}\n` +
    `🚚 ডেলিভারি চার্জ: ৳${order.delivery_charge}\n` +
    `💰 সর্বমোট (COD): ৳${order.total}\n\n` +
    `শীঘ্রই আমাদের টিম আপনার সাথে যোগাযোগ করবে। ধন্যবাদ!`
  );
}

app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'autobizz' });
});

// --- Auth & OTP APIs ---
app.post('/api/auth/register', async (req, res) => {
  const { email, phone, password } = req.body || {};
  if (!email || !phone || !password) {
    return res.status(400).json({ error: 'ইমেইল, মোবাইল নম্বর ও পাসওয়ার্ড আবশ্যক।' });
  }
  const cleanEmail = String(email).trim().toLowerCase();
  const cleanPhone = String(phone).trim();
  if (!/^01[3-9][0-9]{8}$/.test(cleanPhone)) {
    return res.status(400).json({ error: 'সঠিক ১১ ডিজিটের বাংলাদেশি মোবাইল নম্বর দিন (01XXXXXXXXX)।' });
  }
  if (String(password).length < 8) {
    return res.status(400).json({ error: 'পাসওয়ার্ড কমপক্ষে ৮ অক্ষরের হতে হবে।' });
  }

  try {
    const exists = await pool.query(
      'SELECT id FROM users WHERE email = $1 OR phone = $2 LIMIT 1',
      [cleanEmail, cleanPhone]
    );
    if (exists.rows.length > 0) {
      return res.status(409).json({ error: 'এই ইমেইল বা মোবাইল নম্বর দিয়ে আগেই অ্যাকাউন্ট খোলা আছে।' });
    }

    const r = await pool.query(
      `INSERT INTO users (name, email, phone, password_hash, role, credits_balance, is_active, is_phone_verified)
       VALUES ($1, $2, $3, $4, 'merchant', 50, true, false)
       RETURNING id, email, phone, is_phone_verified`,
      [cleanEmail.split('@')[0], cleanEmail, cleanPhone, hashPassword(String(password))]
    );

    res.setHeader(
      'Set-Cookie',
      `autobizz_user=${encodeURIComponent(r.rows[0].id)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`
    );
    res.json({ ok: true, user: r.rows[0] });
  } catch (err) {
    console.error('Register error:', err.message);
    res.status(500).json({ error: 'ডাটাবেস এরর: ' + err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { identifier, password } = req.body || {};
  if (!identifier || !password) {
    return res.status(400).json({ error: 'ইমেইল/মোবাইল এবং পাসওয়ার্ড দিন।' });
  }

  const cleanId = String(identifier).trim();
  try {
    const r = await pool.query(
      `SELECT id, email, phone, password_hash, is_active, is_phone_verified
       FROM users
       WHERE email = $1 OR phone = $2
       LIMIT 1`,
      [cleanId.toLowerCase(), cleanId]
    );
    const user = r.rows[0];
    if (!user || user.password_hash !== hashPassword(String(password))) {
      return res.status(401).json({ error: 'ইমেইল/মোবাইল অথবা পাসওয়ার্ড ভুল।' });
    }
    if (user.is_active === false) {
      return res.status(403).json({ error: 'আপনার অ্যাকাউন্টটি সাময়িকভাবে বন্ধ আছে।' });
    }

    res.setHeader(
      'Set-Cookie',
      `autobizz_user=${encodeURIComponent(user.id)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`
    );
    res.json({
      ok: true,
      user: { id: user.id, email: user.email, phone: user.phone, is_phone_verified: user.is_phone_verified }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'autobizz_user=; Path=/; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/auth/me', async (req, res) => {
  const cookies = parseCookies(req);
  if (!cookies.autobizz_user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  try {
    const r = await pool.query(
      'SELECT id, email, phone, is_phone_verified FROM users WHERE id = $1 LIMIT 1',
      [cookies.autobizz_user]
    );
    if (!r.rows.length) return res.status(401).json({ error: 'Unauthorized' });
    res.json({ user: r.rows[0] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/send-otp', async (req, res) => {
  const cookies = parseCookies(req);
  if (!cookies.autobizz_user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const phone = String(req.body?.phone || '').trim();
  const channel = req.body?.channel === 'sms' ? 'sms' : 'whatsapp';
  if (!/^01[3-9][0-9]{8}$/.test(phone)) {
    return res.status(400).json({ error: 'সঠিক ১১ ডিজিটের বাংলাদেশি মোবাইল নম্বর দিন (01XXXXXXXXX)।' });
  }

  try {
    const code = generateOtp();
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();

    await pool.query(
      `UPDATE users
       SET phone = $1, otp_code = $2, otp_expires_at = $3
       WHERE id = $4`,
      [phone, code, expiresAt, cookies.autobizz_user]
    );

    console.log(`[OTP ${channel.toUpperCase()}] user=${cookies.autobizz_user} phone=${phone} code=${code}`);

    const payload = { ok: true, message: 'OTP পাঠানো হয়েছে।' };
    if (process.env.EXPOSE_DEV_OTP === 'true') {
      payload.dev_otp = code;
    }
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/verify-otp', async (req, res) => {
  const cookies = parseCookies(req);
  if (!cookies.autobizz_user) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const code = String(req.body?.code || '').trim();
  if (!/^[0-9]{6}$/.test(code)) {
    return res.status(400).json({ error: '৬ ডিজিটের সঠিক কোড দিন।' });
  }

  try {
    const r = await pool.query(
      'SELECT otp_code, otp_expires_at FROM users WHERE id = $1 LIMIT 1',
      [cookies.autobizz_user]
    );
    const user = r.rows[0];
    if (!user || !user.otp_code || user.otp_code !== code) {
      return res.status(400).json({ error: 'OTP কোডটি সঠিক নয়।' });
    }
    if (new Date(user.otp_expires_at) < new Date()) {
      return res.status(400).json({ error: 'OTP-এর মেয়াদ শেষ হয়েছে। আবার কোড পাঠান।' });
    }

    await pool.query(
      `UPDATE users
       SET is_phone_verified = true, otp_code = NULL, otp_expires_at = NULL
       WHERE id = $1`,
      [cookies.autobizz_user]
    );

    res.json({ ok: true, verified: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Helper: Fetch Facebook User Profile (Name & Avatar) ---
async function fetchFacebookUserProfile(senderId, pageAccessToken) {
  try {
    const r = await axios.get('[https://graph.facebook.com/v20.0/](https://graph.facebook.com/v20.0/)' + senderId, {
      params: {
        fields: 'first_name,last_name,profile_pic',
        access_token: pageAccessToken
      }
    });
    const fullName = [r.data.first_name, r.data.last_name].filter(Boolean).join(' ').trim();
    return {
      name: fullName || null,
      avatar: r.data.profile_pic || null
    };
  } catch (err) {
    console.error('FB Profile fetch error:', err.response?.data || err.message);
    return { name: null, avatar: null };
  }
}

// --- Meta Webhooks ---
app.get('/webhooks/meta', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === process.env.META_VERIFY_TOKEN) {
    console.log('Webhook verified!');
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
});

app.post('/webhooks/meta', async (req, res) => {
  res.status(200).send('EVENT_RECEIVED');

  try {
    const body = req.body;
    if (body.object !== 'page') return;

    for (const entry of body.entry || []) {
      const pageId = String(entry.id);
      for (const webhookEvent of entry.messaging || []) {
        if (!webhookEvent || !webhookEvent.message || webhookEvent.message.is_echo) continue;

        const senderId = String(webhookEvent.sender.id);
        const messageId = webhookEvent.message.mid;
        const messageText = webhookEvent.message.text || '';
        const attachments = webhookEvent.message.attachments || [];

        const existing = await pool.query('SELECT id FROM messages WHERE message_id = $1', [messageId]);
        if (existing.rows.length > 0) continue;

        const pageRes = await pool.query(
          'SELECT * FROM connected_pages WHERE page_id = $1 AND is_active = true',
          [pageId]
        );
        if (pageRes.rows.length === 0) continue;
        const page = pageRes.rows[0];

        await pool.query(
          `INSERT INTO conversations (page_id, sender_id, last_message_at)
           VALUES ($1, $2, now())
           ON CONFLICT (page_id, sender_id)
           DO UPDATE SET last_message_at = now()`,
          [pageId, senderId]
        );

        const convRes = await pool.query(
          'SELECT sender_name, sender_avatar_url, human_paused_until FROM conversations WHERE page_id = $1 AND sender_id = $2',
          [pageId, senderId]
        );
        const convRow = convRes.rows[0];

        if (!convRow?.sender_name) {
          const profile = await fetchFacebookUserProfile(senderId, page.page_access_token);
          if (profile.name || profile.avatar) {
            await pool.query(
              `UPDATE conversations
               SET sender_name = COALESCE($3, sender_name),
                   sender_avatar_url = COALESCE($4, sender_avatar_url)
               WHERE page_id = $1 AND sender_id = $2`,
              [pageId, senderId, profile.name, profile.avatar]
            );
          }
        }

        const pausedUntil = convRow?.human_paused_until;
        const isHumanPaused = pausedUntil && new Date(pausedUntil) > new Date();

        const msgType =
          attachments.length > 0
            ? attachments[0].type === 'image'
              ? 'image'
              : attachments[0].type === 'audio'
                ? 'audio'
                : 'attachment'
            : 'text';

        if (page.ai_enabled === false || isHumanPaused) {
          await pool.query(
            `INSERT INTO messages (page_id, sender_id, message_id, message_type, incoming_text, ai_reply)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [pageId, senderId, messageId, msgType, messageText || `[${msgType}]`, null]
          );
          continue;
        }

        const delaySec = Number(page.reply_delay_seconds || 0);
        if (delaySec > 0) {
          await new Promise((r) => setTimeout(r, Math.min(delaySec, 15) * 1000));
        }

        const prodRes = await pool.query(
          'SELECT name, sku, price, stock_qty, description, image_url FROM products WHERE page_id = $1',
          [pageId]
        );
        const productInfo = prodRes.rows
          .map((p) => {
            const stockLabel = Number(p.stock_qty || 0) > 0 ? `In stock (${p.stock_qty})` : 'OUT OF STOCK';
            const skuLabel = p.sku ? ` [SKU: ${p.sku}]` : '';
            return `- ${p.name}${skuLabel}: ${p.price} Tk | ${stockLabel} | ${p.description || ''}`;
          })
          .join('\n');

        const deliveryNote = `Delivery Charge: Inside Dhaka ৳${Number(page.inside_dhaka_charge ?? 60)}, Outside Dhaka ৳${Number(page.outside_dhaka_charge ?? 120)}. Do NOT confirm orders for OUT OF STOCK products.`;
        const systemPrompt = `${page.system_prompt || 'You are a helpful sales assistant.'}\n\n${deliveryNote}\n\nAvailable Products:\n${productInfo || 'No products listed yet.'}`;

        const history = await fetchConversationHistory(pageId, senderId, 6);
        let rawAiReply = '';
        let structuredOrderData = null;
        const imageUrl = attachments[0]?.payload?.url;

        if (attachments.length > 0 && attachments[0].type === 'image' && imageUrl) {
          try {
            rawAiReply = await callOpenRouterVision(
              systemPrompt,
              imageUrl,
              messageText || 'কাস্টমার এই প্রোডাক্টের ছবি পাঠিয়েছে। দাম ও তথ্য জানিয়ে রিপ্লাই দাও।'
            );
          } catch (visionErr) {
            console.error('Vision Error, falling back to text:', visionErr.response?.data || visionErr.message);
            const aiResult = await callOpenRouterWithTools(
              systemPrompt,
              messageText || 'কাস্টমার একটি ছবি পাঠিয়েছে, কিন্তু ছবিটি লোড করা যায়নি। ভদ্রভাবে আবার ছবি বা প্রোডাক্টের নাম জানতে চাও।',
              history
            );
            rawAiReply = aiResult.replyText;
            structuredOrderData = aiResult.orderData;
          }
        } else if (attachments.length > 0 && attachments[0].type === 'audio') {
          rawAiReply = 'ধন্যবাদ আপনার ভয়েস মেসেজের জন্য! অনুগ্রহ করে একটু লিখে জানালে দ্রুত তথ্য দিতে পারব।';
        } else if (messageText || attachments.length > 0) {
          const aiResult = await callOpenRouterWithTools(
            systemPrompt,
            messageText || 'কাস্টমার একটি অ্যাটাচমেন্ট পাঠিয়েছে।',
            history
          );
          rawAiReply = aiResult.replyText;
          structuredOrderData = aiResult.orderData;
        }

        if (rawAiReply || structuredOrderData) {
          const fallbackParsed = extractOrderData(rawAiReply);
          const cleanReply = fallbackParsed.cleanReply;
          const orderData = structuredOrderData || fallbackParsed.orderData;
          let finalReply = cleanReply || 'ধন্যবাদ! আপনার তথ্য পেয়েছি।';
          let savedOrderId = null;

          if (orderData && orderData.customer_name && orderData.phone && orderData.address) {
            const norm = normalizeOrderForDb(orderData, page);
            const noteText = `Delivery: ${norm.delivery_zone} (৳${norm.delivery_charge}) | Subtotal: ৳${norm.subtotal}`;

            const orderInsert = await pool.query(
              `INSERT INTO orders (page_id, sender_id, customer_name, phone, address, product_name, quantity, amount, note, status, is_cancelled)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Pending Confirm',false)
               RETURNING id`,
              [
                pageId,
                senderId,
                norm.customer_name,
                norm.phone,
                norm.address,
                norm.product_name,
                norm.quantity,
                norm.total,
                noteText
              ]
            );

            savedOrderId = orderInsert.rows[0]?.id;

            const summaryMsg = buildOrderSummaryMessage(norm, savedOrderId);
            finalReply = cleanReply ? `${cleanReply}\n\n${summaryMsg}` : summaryMsg;
          }

          await sendFacebookMessage(page.page_access_token, senderId, finalReply);
          await pool.query(
            `INSERT INTO messages (page_id, sender_id, message_id, message_type, incoming_text, ai_reply)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [pageId, senderId, messageId, msgType, messageText || `[${msgType}]`, finalReply]
          );

          await chargeConversationCreditIfNeeded(page, senderId);
        }
      }
    }
  } catch (err) {
    console.error('Webhook Error:', err.response?.data || err.stack || err.message);
  }
});

async function chargeConversationCreditIfNeeded(page, senderId) {
  if (!page.owner_id || CONVERSATION_CREDIT_COST <= 0) return;
  const convKey = getConversationKey(page.page_id, senderId);

  const alreadyCharged = await pool.query(
    `SELECT id FROM credit_transactions
     WHERE page_id = $1 AND conversation_key = $2 AND tx_type = 'conversation_charge'
     LIMIT 1`,
    [page.page_id, convKey]
  );
  if (alreadyCharged.rows.length > 0) return;

  await pool.query(
    `INSERT INTO credit_transactions (user_id, page_id, conversation_key, tx_type, amount_cr, description)
     VALUES ($1, $2, $3, 'conversation_charge', $4, $5)`,
    [page.owner_id, page.page_id, convKey, -CONVERSATION_CREDIT_COST, `Conversation charge for ${senderId}`]
  );
  await pool.query(
    'UPDATE users SET credits_balance = GREATEST(0, credits_balance - $1) WHERE id = $2',
    [CONVERSATION_CREDIT_COST, page.owner_id]
  );
}

// --- Dashboard APIs ---
app.get('/api/pages', requireAuth, async (req, res) => {
  try {
    const cookies = parseCookies(req);
    const userId = cookies.autobizz_user;

    let isAdmin = false;
    if (userId) {
      const u = await pool.query('SELECT role FROM users WHERE id = $1 LIMIT 1', [userId]);
      isAdmin = u.rows[0]?.role === 'admin' || u.rows[0]?.role === 'super_admin';
    }

    const r =
      userId && !isAdmin
        ? await pool.query(
            `SELECT p.*, u.name AS owner_name, u.credits_balance
             FROM connected_pages p
             LEFT JOIN users u ON u.id = p.owner_id
             WHERE p.owner_id = $1
             ORDER BY p.id DESC`,
            [userId]
          )
        : await pool.query(
            `SELECT p.*, u.name AS owner_name, u.credits_balance
             FROM connected_pages p
             LEFT JOIN users u ON u.id = p.owner_id
             ORDER BY p.id DESC`
          );

    res.json(r.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/pages/:pageId/settings', requireAuth, async (req, res) => {
  const {
    page_name,
    system_prompt,
    is_active,
    ai_enabled,
    auto_pause_on_human,
    auto_pause_minutes,
    reply_delay_seconds,
    courier_provider,
    courier_api_key,
    courier_secret_key,
    courier_auto_book,
    bdcourier_api_key,
    inside_dhaka_charge,
    outside_dhaka_charge
  } = req.body;
  try {
    const authCheck = await getAuthorizedPage(req.params.pageId, req.user);
    if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });

    const existing = authCheck.page;
    const nextCourierApiKey =
      courier_api_key === undefined ? existing.courier_api_key : (courier_api_key || null);
    const nextCourierSecretKey =
      courier_secret_key === undefined ? existing.courier_secret_key : (courier_secret_key || null);
    const nextBdcourierApiKey =
      bdcourier_api_key === undefined ? existing.bdcourier_api_key : (bdcourier_api_key || null);

    const r = await pool.query(
      `UPDATE connected_pages
       SET page_name = COALESCE($2, page_name),
           system_prompt = COALESCE($3, system_prompt),
           is_active = COALESCE($4, is_active),
           ai_enabled = COALESCE($5, ai_enabled),
           auto_pause_on_human = COALESCE($6, auto_pause_on_human),
           auto_pause_minutes = COALESCE($7, auto_pause_minutes),
           reply_delay_seconds = COALESCE($8, reply_delay_seconds),
           courier_provider = COALESCE($9, courier_provider),
           courier_api_key = $10,
           courier_secret_key = $11,
           courier_auto_book = COALESCE($12, courier_auto_book),
           bdcourier_api_key = $13,
           inside_dhaka_charge = COALESCE($14, inside_dhaka_charge),
           outside_dhaka_charge = COALESCE($15, outside_dhaka_charge)
       WHERE page_id = $1
       RETURNING *`,
      [
        req.params.pageId,
        page_name,
        system_prompt,
        is_active,
        ai_enabled,
        auto_pause_on_human,
        auto_pause_minutes,
        reply_delay_seconds,
        courier_provider,
        nextCourierApiKey,
        nextCourierSecretKey,
        courier_auto_book,
        nextBdcourierApiKey,
        inside_dhaka_charge !== undefined ? Number(inside_dhaka_charge) : null,
        outside_dhaka_charge !== undefined ? Number(outside_dhaka_charge) : null
      ]
    );
    res.json(r.rows[0] || null);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/pages/:pageId', requireAuth, async (req, res) => {
  try {
    const authCheck = await getAuthorizedPage(req.params.pageId, req.user);
    if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });

    const page = authCheck.page;
    const token = String(page.page_access_token || '').trim();

    if (token) {
      try {
        await axios.delete(
          `[https://graph.facebook.com/v20.0/$](https://graph.facebook.com/v20.0/$){encodeURIComponent(page.page_id)}/subscribed_apps`,
          { params: { access_token: token } }
        );
      } catch (fbErr) {
        console.error('FB unsubscribe error:', fbErr.response?.data || fbErr.message);
      }
    }

    await pool.query(
      `UPDATE connected_pages
       SET is_active = false, ai_enabled = false, page_access_token = ''
       WHERE page_id = $1`,
      [page.page_id]
    );

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/dashboard/overview', requireAuth, async (req, res) => {
  const pageId = req.query.page_id;
  try {
    const params = pageId ? [pageId] : [];
    const wherePage = pageId ? 'WHERE page_id = $1' : '';

    const msgStats = await pool.query(
      `SELECT
         COUNT(DISTINCT sender_id)::int AS total_conversations,
         COUNT(*) FILTER (WHERE incoming_text IS NOT NULL)::int AS customer_messages,
         COUNT(*) FILTER (WHERE ai_reply IS NOT NULL AND ai_reply <> '[HUMAN_REPLY]')::int AS ai_replies,
         COUNT(*) FILTER (WHERE ai_reply = '[HUMAN_REPLY]')::int AS human_replies
       FROM messages ${wherePage}`,
      params
    );

    const orderStats = await pool.query(
      `SELECT COUNT(*) FILTER (WHERE is_cancelled = false)::int AS orders_captured
       FROM orders ${wherePage}`,
      params
    );

    const creditStats = await pool.query(
      `SELECT
         COALESCE(SUM(ABS(amount_cr)) FILTER (WHERE tx_type = 'conversation_charge'), 0)::numeric(12,2) AS credits_used,
         COALESCE(SUM(amount_cr) FILTER (WHERE tx_type = 'topup'), 0)::numeric(12,2) AS credits_topup
       FROM credit_transactions ${wherePage}`,
      params
    );

    const workload = await pool.query(
      `SELECT
         to_char(created_at, 'MM-DD') AS day,
         COUNT(*)::int AS total_msgs,
         COUNT(*) FILTER (WHERE ai_reply IS NOT NULL AND ai_reply <> '[HUMAN_REPLY]')::int AS ai_msgs
       FROM messages ${wherePage}
       GROUP BY 1 ORDER BY 1 DESC LIMIT 7`,
      params
    );

    const txRecent = await pool.query(
      `SELECT id, tx_type, amount_cr, description, created_at
       FROM credit_transactions ${wherePage}
       ORDER BY created_at DESC LIMIT 20`,
      params
    );

    const m = msgStats.rows[0];
    const totalReplies = m.ai_replies + m.human_replies;
    const automationRate = totalReplies > 0 ? Number(((m.ai_replies / totalReplies) * 100).toFixed(1)) : 0;
    const creditsUsed = Number(creditStats.rows[0].credits_used || 0);
    const costPerConv = m.total_conversations > 0 ? Number((creditsUsed / m.total_conversations).toFixed(2)) : 0;

    res.json({
      total_conversations: m.total_conversations,
      ai_replies: m.ai_replies,
      customer_messages: m.customer_messages,
      human_replies: m.human_replies,
      orders_captured: orderStats.rows[0].orders_captured,
      automation_rate: automationRate,
      credits_used: creditsUsed,
      credits_topup: Number(creditStats.rows[0].credits_topup || 0),
      cost_per_conversation: costPerConv,
      workload: workload.rows.reverse(),
      credit_transactions: txRecent.rows
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/inbox', requireAuth, async (req, res) => {
  const pageId = req.query.page_id;
  if (!pageId) return res.status(400).json({ error: 'page_id required' });
  try {
    const authCheck = await getAuthorizedPage(pageId, req.user);
    if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });
    const threads = await pool.query(
      `SELECT DISTINCT ON (m.sender_id)
         m.sender_id,
         m.incoming_text,
         m.ai_reply,
         m.created_at,
         c.human_paused_until,
         c.sender_name,
         c.sender_avatar_url
       FROM messages m
       LEFT JOIN conversations c
         ON c.page_id = m.page_id AND c.sender_id = m.sender_id
       WHERE m.page_id = $1
       ORDER BY m.sender_id, m.created_at DESC`,
      [pageId]
    );

    const now = Date.now();
    const enriched = threads.rows.map((t) => {
      const lastMs = t.created_at ? new Date(t.created_at).getTime() : 0;
      const within24h = lastMs > 0 && now - lastMs < 24 * 60 * 60 * 1000;
      return {
        ...t,
        display_name: t.sender_name || `Customer #${String(t.sender_id).slice(-6)}`,
        window_open: within24h
      };
    });

    res.json(enriched);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/inbox/toggle-ai', requireAuth, async (req, res) => {
  const { page_id, sender_id, pause_minutes = 60, enable_ai = false } = req.body;
  try {
    const authCheck = await getAuthorizedPage(page_id, req.user);
    if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });
    const pausedUntil = enable_ai ? null : new Date(Date.now() + Number(pause_minutes) * 60000).toISOString();
    const r = await pool.query(
      `INSERT INTO conversations (page_id, sender_id, human_paused_until, last_message_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (page_id, sender_id)
       DO UPDATE SET human_paused_until = $3
       RETURNING *`,
      [page_id, sender_id, pausedUntil]
    );
    res.json(r.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/inbox/reply', requireAuth, async (req, res) => {
  const { page_id, sender_id, text } = req.body;
  try {
    const authCheck = await getAuthorizedPage(page_id, req.user);
    if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });
    const page = authCheck.page;

    await sendFacebookMessage(page.page_access_token, sender_id, text);

    if (page.auto_pause_on_human !== false) {
      const mins = Number(page.auto_pause_minutes || 60);
      const until = new Date(Date.now() + mins * 60000).toISOString();
      await pool.query(
        `INSERT INTO conversations (page_id, sender_id, human_paused_until, last_message_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (page_id, sender_id)
         DO UPDATE SET human_paused_until = $3`,
        [page_id, sender_id, until]
      );
    }

    await pool.query(
      `INSERT INTO messages (page_id, sender_id, message_id, message_type, incoming_text, ai_reply)
       VALUES ($1, $2, $3, 'human', $4, '[HUMAN_REPLY]')`,
      [page_id, sender_id, `human_${Date.now()}`, text]
    );

    res.json({ ok: true });
  } catch (err) {
    const fbErr = err.response?.data?.error || null;
    console.error('Inbox reply FB error:', fbErr || err.message);
    res.status(err.response?.status || 500).json({
      error: fbErr?.message || err.message,
      fb_code: fbErr?.code || null,
      fb_subcode: fbErr?.error_subcode || null
    });
  }
});

// --- Orders CRUD ---
app.get('/api/orders', requireAuth, async (req, res) => {
  const pageId = req.query.page_id;
  try {
    if (pageId) {
      const authCheck = await getAuthorizedPage(pageId, req.user);
      if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });
      const r = await pool.query('SELECT * FROM orders WHERE page_id = $1 ORDER BY id DESC', [pageId]);
      return res.json(r.rows);
    }
    const r = isAdminUser(req.user)
      ? await pool.query('SELECT * FROM orders ORDER BY id DESC')
      : await pool.query(
          `SELECT o.* FROM orders o
           JOIN connected_pages p ON p.page_id = o.page_id
           WHERE p.owner_id = $1
           ORDER BY o.id DESC`,
          [req.user.id]
        );
    res.json(r.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/orders', requireAuth, async (req, res) => {
  const { page_id, sender_id, customer_name, phone, address, product_name, quantity, amount, note, status } = req.body;
  try {
    const authCheck = await getAuthorizedPage(page_id, req.user);
    if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });

    const initialStatus = status || 'Pending Confirm';
    const r = await pool.query(
      `INSERT INTO orders (page_id, sender_id, customer_name, phone, address, product_name, quantity, amount, note, status, is_cancelled)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,false) RETURNING *`,
      [page_id, sender_id || null, customer_name, phone, address, product_name, quantity || 1, amount || 0, note || '', initialStatus]
    );
    res.json(r.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/orders/:id/status', requireAuth, async (req, res) => {
  try {
    const oRes = await pool.query('SELECT * FROM orders WHERE id = $1 LIMIT 1', [req.params.id]);
    const order = oRes.rows[0];
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const authCheck = await getAuthorizedPage(order.page_id, req.user);
    if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });

    const nextStatus = String(req.body.status || '').trim();
    const isCancelled = nextStatus === 'Cancelled';

    const r = await pool.query(
      'UPDATE orders SET status = $2, is_cancelled = $3 WHERE id = $1 RETURNING *',
      [req.params.id, nextStatus, isCancelled]
    );
    const updatedOrder = r.rows[0];

    if (nextStatus === 'Confirmed' && !updatedOrder.is_cancelled) {
      await deductStockForOrder(updatedOrder.id);
    }

    if (nextStatus === 'Confirmed' && !updatedOrder.is_cancelled && !updatedOrder.courier_tracking_code) {
      const page = authCheck.page;
      if (!page.courier_api_key || !page.courier_secret_key) {
        return res.json({
          ...updatedOrder,
          booked: false,
          booking_message: 'Confirmed, but Steadfast credentials are not connected.'
        });
      }

      const parcel = await createSteadfastParcel(page, updatedOrder.id, updatedOrder);
      if (!parcel.ok) {
        const failed = await pool.query(
          `UPDATE orders SET courier_status = 'Booking Failed' WHERE id = $1 RETURNING *`,
          [updatedOrder.id]
        );
        return res.status(400).json({
          error: parcel.error || 'Steadfast booking failed',
          order: failed.rows[0]
        });
      }

      const booked = await pool.query(
        `UPDATE orders
         SET courier_provider = 'steadfast',
             courier_consignment_id = $2,
             courier_tracking_code = $3,
             courier_status = $4,
             status = 'Booked'
         WHERE id = $1
         RETURNING *`,
        [updatedOrder.id, parcel.consignment_id, parcel.tracking_code, parcel.status]
      );

      return res.json({
        ...booked.rows[0],
        booked: true,
        parcel
      });
    }

    res.json(updatedOrder);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/orders/:id/cancel', requireAuth, async (req, res) => {
  try {
    const oRes = await pool.query('SELECT * FROM orders WHERE id = $1 LIMIT 1', [req.params.id]);
    const order = oRes.rows[0];
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const authCheck = await getAuthorizedPage(order.page_id, req.user);
    if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });

    const r = await pool.query(
      `UPDATE orders SET is_cancelled = true, status = 'Cancelled' WHERE id = $1 RETURNING *`,
      [req.params.id]
    );
    res.json(r.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/orders/:id/fraud-check', requireAuth, async (req, res) => {
  try {
    const oRes = await pool.query('SELECT * FROM orders WHERE id = $1 LIMIT 1', [req.params.id]);
    const order = oRes.rows[0];
    if (!order) return res.status(404).json({ error: 'Order not found' });

    const authCheck = await getAuthorizedPage(order.page_id, req.user);
    if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });

    const apiKey = authCheck.page.bdcourier_api_key;
    if (!apiKey) return res.status(400).json({ error: 'BDcourier API key not configured for this page' });

    const fraudData = await checkFraudWithBDCourier(order.phone, apiKey);
    if (!fraudData) return res.status(502).json({ error: 'BDcourier check failed' });

    const riskScore =
      typeof fraudData.risk_score === 'number'
        ? fraudData.risk_score
        : typeof fraudData.courierData?.summary?.success_ratio === 'number'
          ? Number((100 - fraudData.courierData.summary.success_ratio).toFixed(2))
          : null;

    const u = await pool.query(
      'UPDATE orders SET fraud_risk_score = $2, fraud_summary = $3::jsonb WHERE id = $1 RETURNING *',
      [order.id, riskScore, JSON.stringify(fraudData)]
    );
    res.json({ ok: true, order: u.rows[0], fraud: fraudData });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/orders/:id/book-courier', requireAuth, async (req, res) => {
  try {
    const oRes = await pool.query('SELECT * FROM orders WHERE id = $1 LIMIT 1', [req.params.id]);
    const order = oRes.rows[0];
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (order.is_cancelled) return res.status(400).json({ error: 'Cancelled order cannot be booked' });

    const authCheck = await getAuthorizedPage(order.page_id, req.user);
    if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });

    const parcel = await createSteadfastParcel(authCheck.page, order.id, order);
    if (!parcel.ok) return res.status(400).json({ error: parcel.error });

    await deductStockForOrder(order.id);

    const u = await pool.query(
      `UPDATE orders
       SET courier_provider = 'steadfast',
           courier_consignment_id = $2,
           courier_tracking_code = $3,
           courier_status = $4,
           status = 'Booked'
       WHERE id = $1
       RETURNING *`,
      [order.id, parcel.consignment_id, parcel.tracking_code, parcel.status]
    );
    res.json({ ok: true, order: u.rows[0], parcel });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/orders/:id/confirm-and-book', requireAuth, async (req, res) => {
  try {
    const oRes = await pool.query('SELECT * FROM orders WHERE id = $1 LIMIT 1', [req.params.id]);
    const order = oRes.rows[0];
    if (!order) return res.status(404).json({ error: 'Order not found' });
    if (order.is_cancelled) return res.status(400).json({ error: 'Cancelled order cannot be confirmed' });

    const authCheck = await getAuthorizedPage(order.page_id, req.user);
    if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });

    await pool.query(`UPDATE orders SET status = 'Confirmed' WHERE id = $1`, [order.id]);
    await deductStockForOrder(order.id);

    const page = authCheck.page;
    if (!page.courier_api_key || !page.courier_secret_key) {
      const updated = await pool.query('SELECT * FROM orders WHERE id = $1', [order.id]);
      return res.json({
        ok: true,
        booked: false,
        message: 'Order confirmed. Steadfast is not connected yet.',
        order: updated.rows[0]
      });
    }

    const parcel = await createSteadfastParcel(page, order.id, order);
    if (!parcel.ok) {
      const failed = await pool.query(
        `UPDATE orders SET courier_status = 'Booking Failed' WHERE id = $1 RETURNING *`,
        [order.id]
      );
      return res.status(400).json({
        ok: false,
        booked: false,
        error: parcel.error || 'Steadfast booking failed',
        order: failed.rows[0]
      });
    }

    const booked = await pool.query(
      `UPDATE orders
       SET courier_provider = 'steadfast',
           courier_consignment_id = $2,
           courier_tracking_code = $3,
           courier_status = $4,
           status = 'Booked'
       WHERE id = $1
       RETURNING *`,
      [order.id, parcel.consignment_id, parcel.tracking_code, parcel.status]
    );

    return res.json({
      ok: true,
      booked: true,
      order: booked.rows[0],
      parcel
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Products ---
app.get('/api/products', requireAuth, async (req, res) => {
  try {
    if (req.query.page_id) {
      const authCheck = await getAuthorizedPage(req.query.page_id, req.user);
      if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });
      const r = await pool.query('SELECT * FROM products WHERE page_id = $1 ORDER BY id DESC', [req.query.page_id]);
      return res.json(r.rows);
    }
    const r = isAdminUser(req.user)
      ? await pool.query('SELECT * FROM products ORDER BY id DESC')
      : await pool.query(
          `SELECT pr.* FROM products pr
           JOIN connected_pages p ON p.page_id = pr.page_id
           WHERE p.owner_id = $1
           ORDER BY pr.id DESC`,
          [req.user.id]
        );
    res.json(r.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/products', requireAuth, async (req, res) => {
  const { page_id, name, sku, price, stock_qty, description, image_url } = req.body;
  try {
    const authCheck = await getAuthorizedPage(page_id, req.user);
    if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });

    const result = await pool.query(
      `INSERT INTO products (page_id, name, sku, price, stock_qty, description, image_url)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        page_id,
        name,
        sku || null,
        Number(price || 0),
        Math.max(0, Number(stock_qty || 0)),
        description || '',
        image_url || null
      ]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/products/:id', requireAuth, async (req, res) => {
  const { name, sku, price, stock_qty, description, image_url } = req.body;
  try {
    const prRes = await pool.query('SELECT page_id FROM products WHERE id = $1 LIMIT 1', [req.params.id]);
    if (!prRes.rows.length) return res.status(404).json({ error: 'Product not found' });

    const authCheck = await getAuthorizedPage(prRes.rows[0].page_id, req.user);
    if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });

    const r = await pool.query(
      `UPDATE products
       SET name = COALESCE($2, name),
           sku = COALESCE($3, sku),
           price = COALESCE($4, price),
           stock_qty = COALESCE($5, stock_qty),
           description = COALESCE($6, description),
           image_url = COALESCE($7, image_url)
       WHERE id = $1
       RETURNING *`,
      [
        req.params.id,
        name !== undefined ? name : null,
        sku !== undefined ? sku : null,
        price !== undefined ? Number(price) : null,
        stock_qty !== undefined ? Math.max(0, Number(stock_qty)) : null,
        description !== undefined ? description : null,
        image_url !== undefined ? image_url : null
      ]
    );
    res.json(r.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/products/:id', requireAuth, async (req, res) => {
  try {
    const prRes = await pool.query('SELECT page_id FROM products WHERE id = $1 LIMIT 1', [req.params.id]);
    if (!prRes.rows.length) return res.status(404).json({ error: 'Product not found' });

    const authCheck = await getAuthorizedPage(prRes.rows[0].page_id, req.user);
    if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });

    await pool.query('DELETE FROM products WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Super Admin APIs ---
app.get('/api/admin/users', requireAuth, requireAdmin, async (req, res) => {
  try {
    const r = await pool.query('SELECT * FROM users ORDER BY created_at DESC');
    res.json(r.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/credits', requireAuth, requireAdmin, async (req, res) => {
  const { user_id, amount_cr, description } = req.body;
  try {
    const amt = Number(amount_cr);
    await pool.query(
      `INSERT INTO credit_transactions (user_id, tx_type, amount_cr, description)
       VALUES ($1, 'topup', $2, $3)`,
      [user_id, amt, description || 'Super Admin Top-up']
    );
    const u = await pool.query(
      'UPDATE users SET credits_balance = credits_balance + $1 WHERE id = $2 RETURNING *',
      [amt, user_id]
    );
    res.json(u.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/admin/users/:id/status', requireAuth, requireAdmin, async (req, res) => {
  try {
    const r = await pool.query(
      'UPDATE users SET is_active = $2 WHERE id = $1 RETURNING *',
      [req.params.id, Boolean(req.body.is_active)]
    );
    res.json(r.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/messages/:pageId', requireAuth, async (req, res) => {
  try {
    const authCheck = await getAuthorizedPage(req.params.pageId, req.user);
    if (authCheck.error) return res.status(authCheck.status).json({ error: authCheck.error });
    const result = await pool.query(
      'SELECT * FROM messages WHERE page_id = $1 ORDER BY created_at DESC LIMIT 50',
      [req.params.pageId]
    );
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Facebook OAuth Onboarding ---
app.get('/auth/facebook', async (req, res) => {
  const cookies = parseCookies(req);
  const ownerId = req.query.owner_id || cookies.autobizz_user || '';
  const state = crypto.randomBytes(16).toString('hex');
  await saveOAuthSession(state, 'oauth_state', ownerId, {});

  const scopes = [
    'pages_show_list',
    'pages_messaging',
    'pages_manage_metadata',
    'pages_read_engagement'
  ].join(',');

  const configId = process.env.META_CONFIG_ID;
  const authUrl = configId
    ? '[https://www.facebook.com/v20.0/dialog/oauth](https://www.facebook.com/v20.0/dialog/oauth)' +
      `?client_id=${encodeURIComponent(process.env.META_APP_ID)}` +
      `&redirect_uri=${encodeURIComponent(process.env.META_REDIRECT_URI)}` +
      `&state=${encodeURIComponent(state)}` +
      `&config_id=${encodeURIComponent(configId)}`
    : '[https://www.facebook.com/v20.0/dialog/oauth](https://www.facebook.com/v20.0/dialog/oauth)' +
      `?client_id=${encodeURIComponent(process.env.META_APP_ID)}` +
      `&redirect_uri=${encodeURIComponent(process.env.META_REDIRECT_URI)}` +
      `&state=${encodeURIComponent(state)}` +
      `&scope=${encodeURIComponent(scopes)}`;

  res.redirect(authUrl);
});

app.get('/auth/facebook/callback', async (req, res) => {
  const { code, state, error } = req.query;
  if (error) return res.redirect('/dashboard?fb_error=' + encodeURIComponent(error));

  const session = await consumeOAuthSession(state, 'oauth_state');
  if (!session) return res.redirect('/dashboard?fb_error=invalid_state');

  try {
    const tokenRes = await axios.get('[https://graph.facebook.com/v20.0/oauth/access_token](https://graph.facebook.com/v20.0/oauth/access_token)', {
      params: {
        client_id: process.env.META_APP_ID,
        client_secret: process.env.META_APP_SECRET,
        redirect_uri: process.env.META_REDIRECT_URI,
        code
      }
    });

    const userAccessToken = tokenRes.data.access_token;
    const pagesRes = await axios.get('[https://graph.facebook.com/v20.0/me/accounts](https://graph.facebook.com/v20.0/me/accounts)', {
      params: {
        access_token: userAccessToken,
        fields: 'id,name,access_token,picture.type(large){url}',
        limit: 100
      }
    });

    const fbPages = Array.isArray(pagesRes.data?.data) ? pagesRes.data.data : [];
    console.log('FB me/accounts count:', fbPages.length, 'paging:', pagesRes.data?.paging || null);

    if (fbPages.length === 0) {
      try {
        const meRes = await axios.get('[https://graph.facebook.com/v20.0/me](https://graph.facebook.com/v20.0/me)', {
          params: { access_token: userAccessToken, fields: 'id,name' }
        });
        const bizRes = await axios.get('[https://graph.facebook.com/v20.0/me/businesses](https://graph.facebook.com/v20.0/me/businesses)', {
          params: { access_token: userAccessToken, fields: 'id,name' }
        });
        console.log('FB token user:', meRes.data, 'businesses:', bizRes.data?.data || []);
      } catch (diagErr) {
        console.error('FB diag error:', diagErr.response?.data || diagErr.message);
      }
    }

    const selectKey = crypto.randomBytes(16).toString('hex');
    await saveOAuthSession(selectKey, 'selectable_pages', session.owner_id, { pages: fbPages });

    res.redirect('/dashboard?connect_session=' + encodeURIComponent(selectKey));
  } catch (err) {
    console.error('FB OAuth Error:', err.response?.data || err.message);
    res.redirect('/dashboard?fb_error=oauth_failed');
  }
});

app.get('/api/facebook/selectable-pages', requireAuth, async (req, res) => {
  const row = await peekOAuthSession(req.query.session, 'selectable_pages');
  if (!row) return res.status(404).json({ error: 'Session expired' });
  const pages = Array.isArray(row.payload?.pages) ? row.payload.pages : [];
  res.json(pages.map((p) => ({
    id: p.id,
    name: p.name,
    picture_url: p.picture?.data?.url || null
  })));
});

app.post('/api/facebook/connect-pages', requireAuth, async (req, res) => {
  const { session, page_ids } = req.body;
  const row = await peekOAuthSession(session, 'selectable_pages');
  if (!row) return res.status(400).json({ error: 'Session expired' });

  const pages = Array.isArray(row.payload?.pages) ? row.payload.pages : [];
  const selected = pages.filter((p) => (page_ids || []).includes(p.id));
  const saved = [];
  const cookies = parseCookies(req);
  const ownerId = row.owner_id || cookies.autobizz_user || null;

  try {
    for (const p of selected) {
      await axios.post(
        '[https://graph.facebook.com/v20.0/](https://graph.facebook.com/v20.0/)' + p.id + '/subscribed_apps',
        null,
        { params: { subscribed_fields: 'messages,messaging_postbacks', access_token: p.access_token } }
      );

      const picUrl = p.picture?.data?.url || null;
      const r = await pool.query(
        `INSERT INTO connected_pages (page_id, page_name, page_picture_url, page_access_token, owner_id, is_active, ai_enabled)
         VALUES ($1, $2, $3, $4, $5, true, true)
         ON CONFLICT (page_id)
         DO UPDATE SET page_name = EXCLUDED.page_name,
                       page_picture_url = EXCLUDED.page_picture_url,
                       page_access_token = EXCLUDED.page_access_token,
                       owner_id = COALESCE(EXCLUDED.owner_id, connected_pages.owner_id),
                       is_active = true
         RETURNING page_id, page_name, page_picture_url, is_active`,
        [String(p.id), p.name, picUrl, p.access_token, ownerId]
      );
      saved.push(r.rows[0]);
    }

    await consumeOAuthSession(session, 'selectable_pages');
    res.json({ ok: true, connected: saved });
  } catch (err) {
    console.error('FB Connect Error:', err.response?.data || err.message);
    res.status(500).json({ error: err.message });
  }
});

async function fetchConversationHistory(pageId, senderId, limit = 6) {
  const r = await pool.query(
    `SELECT incoming_text, ai_reply
     FROM messages
     WHERE page_id = $1 AND sender_id = $2
     ORDER BY created_at DESC
     LIMIT $3`,
    [pageId, senderId, limit]
  );

  const history = [];
  for (const row of r.rows.reverse()) {
    if (row.incoming_text && !row.incoming_text.startsWith('[')) {
      history.push({ role: 'user', content: row.incoming_text });
    }
    if (row.ai_reply && row.ai_reply !== '[HUMAN_REPLY]') {
      history.push({ role: 'assistant', content: row.ai_reply });
    }
  }
  return history;
}

const ORDER_TOOL = [
  {
    type: 'function',
    function: {
      name: 'create_order',
      description: 'Save a confirmed COD customer order when customer_name, phone, address, and items are known.',
      parameters: {
        type: 'object',
        properties: {
          customer_name: { type: 'string' },
          phone: { type: 'string' },
          address: { type: 'string' },
          delivery_zone: { type: 'string', enum: ['inside_dhaka', 'outside_dhaka'] },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                qty: { type: 'number' },
                unit_price: { type: 'number' }
              },
              required: ['name', 'qty', 'unit_price']
            }
          }
        },
        required: ['customer_name', 'phone', 'address', 'delivery_zone', 'items']
      }
    }
  }
];

async function callOpenRouterWithTools(systemPrompt, userText, history = []) {
  const messages = [
    { role: 'system', content: systemPrompt },
    ...history,
    { role: 'user', content: userText }
  ];

  const response = await axios.post(
    '[https://openrouter.ai/api/v1/chat/completions](https://openrouter.ai/api/v1/chat/completions)',
    {
      model: process.env.OPENROUTER_TEXT_MODEL || 'openai/gpt-4o-mini',
      messages,
      tools: ORDER_TOOL,
      tool_choice: 'auto'
    },
    {
      headers: {
        Authorization: `Bearer ${(process.env.OPENROUTER_API_KEY || '').trim()}`,
        'Content-Type': 'application/json'
      },
      timeout: 30000
    }
  );

  const msg = response.data.choices?.[0]?.message || {};
  let orderData = null;

  const toolCall = Array.isArray(msg.tool_calls)
    ? msg.tool_calls.find((t) => t.function?.name === 'create_order')
    : null;

  if (toolCall?.function?.arguments) {
    try {
      orderData = JSON.parse(toolCall.function.arguments);
    } catch (e) {
      console.error('Tool JSON parse error:', e.message);
    }
  }

  let content = msg.content || '';
  if (!orderData && content) {
    const fallback = extractOrderData(content);
    content = fallback.cleanReply;
    orderData = fallback.orderData;
  }

  return { replyText: content.trim(), orderData };
}

async function callOpenRouterText(systemPrompt, userText) {
  const response = await axios.post(
    '[https://openrouter.ai/api/v1/chat/completions](https://openrouter.ai/api/v1/chat/completions)',
    {
      model: process.env.OPENROUTER_TEXT_MODEL || 'openai/gpt-4o-mini',
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userText }
      ]
    },
    {
      headers: {
        Authorization: `Bearer ${(process.env.OPENROUTER_API_KEY || '').trim()}`,
        'Content-Type': 'application/json'
      },
      timeout: 30000
    }
  );
  return response.data.choices[0].message.content;
}

async function callOpenRouterVision(systemPrompt, imageUrl, promptText) {
  const response = await axios.post(
    '[https://openrouter.ai/api/v1/chat/completions](https://openrouter.ai/api/v1/chat/completions)',
    {
      model: process.env.OPENROUTER_VISION_MODEL || 'openai/gpt-4o-mini',
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: [
            { type: 'text', text: promptText },
            { type: 'image_url', image_url: { url: imageUrl } }
          ]
        }
      ]
    },
    {
      headers: {
        Authorization: `Bearer ${(process.env.OPENROUTER_API_KEY || '').trim()}`,
        'Content-Type': 'application/json'
      },
      timeout: 30000
    }
  );
  return response.data.choices[0].message.content;
}

async function checkFraudWithBDCourier(phone, apiKey) {
  if (!phone || !apiKey) return null;
  try {
    const res = await axios.post(
      '[https://bdcourier.com/api/courier-check](https://bdcourier.com/api/courier-check)',
      { phone },
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        timeout: 10000
      }
    );
    return res.data || null;
  } catch (err) {
    console.error('BDcourier check error:', err.response?.data || err.message);
    return null;
  }
}

async function createSteadfastParcel(page, orderId, order) {
  if (!page.courier_api_key || !page.courier_secret_key) {
    return { ok: false, error: 'Steadfast credentials missing' };
  }
  try {
    const res = await axios.post(
      '[https://portal.packzy.com/api/v1/create_order](https://portal.packzy.com/api/v1/create_order)',
      {
        invoice: `AB-${orderId}`,
        recipient_name: order.customer_name,
        recipient_phone: order.phone,
        recipient_address: order.address,
        cod_amount: Number(order.total || order.amount || 0),
        note: order.note || 'AutoBiz COD Order'
      },
      {
        headers: {
          'Api-Key': page.courier_api_key,
          'Secret-Key': page.courier_secret_key,
          'Content-Type': 'application/json'
        },
        timeout: 15000
      }
    );

    const consignment = res.data?.consignment || {};
    return {
      ok: true,
      consignment_id: consignment.consignment_id ? String(consignment.consignment_id) : null,
      tracking_code: consignment.tracking_code || null,
      status: consignment.status || 'in_review',
      raw: res.data
    };
  } catch (err) {
    console.error('Steadfast booking error:', err.response?.data || err.message);
    return { ok: false, error: err.response?.data?.message || err.message };
  }
}

async function sendFacebookMessage(pageAccessToken, recipientId, text) {
  const token = String(pageAccessToken || '').trim();
  const recipient = String(recipientId || '').trim();
  if (!token) throw new Error('Facebook page access token is missing');
  if (!recipient) throw new Error('Facebook recipient ID is missing');
  await axios.post(
    '[https://graph.facebook.com/v20.0/me/messages?access_token=](https://graph.facebook.com/v20.0/me/messages?access_token=)' + encodeURIComponent(token),
    {
      recipient: { id: recipient },
      message: { text }
    }
  );
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
