require('dotenv').config();
const express = require('express');
const cors = require('cors');
const axios = require('axios');
const { Pool } = require('pg');

const app = express();
app.use(cors());
app.use(express.json());

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

app.get('/', (req, res) => {
  res.send('AI Auto-Reply SaaS Backend is Running!');
});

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

    for (const entry of body.entry) {
      const pageId = entry.id;
      const webhookEvent = entry.messaging && entry.messaging[0];
      if (!webhookEvent || !webhookEvent.message || webhookEvent.message.is_echo) continue;

      const senderId = webhookEvent.sender.id;
      const messageId = webhookEvent.message.mid;
      const messageText = webhookEvent.message.text || '';
      const attachments = webhookEvent.message.attachments || [];

      const existing = await pool.query('SELECT id FROM messages WHERE message_id = $1', [messageId]);
      if (existing.rows.length > 0) continue;

      const pageRes = await pool.query('SELECT * FROM connected_pages WHERE page_id = $1 AND is_active = true', [pageId]);
      if (pageRes.rows.length === 0) continue;
      const page = pageRes.rows[0];

      const prodRes = await pool.query('SELECT name, price, description FROM products WHERE page_id = $1', [pageId]);
      const productInfo = prodRes.rows.map(p => `- ${p.name}: ${p.price} Tk (${p.description})`).join('\n');

      const systemPrompt = `${page.system_prompt}\n\nAvailable Products:\n${productInfo || 'No products listed yet.'}`;

      let msgType = 'text';
      let aiReply = '';

      if (attachments.length > 0) {
        const att = attachments[0];
        if (att.type === 'image') {
          msgType = 'image';
          aiReply = await callOpenRouterVision(
            systemPrompt,
            att.payload.url,
            messageText || 'কাস্টমার এই প্রোডাক্টের ছবি পাঠিয়েছে। দাম ও তথ্য জানিয়ে রিপ্লাই দাও।'
          );
        } else if (att.type === 'audio') {
          msgType = 'audio';
          aiReply = 'ধন্যবাদ আপনার ভয়েস মেসেজের জন্য! অনুগ্রহ করে একটু লিখে জানালে দ্রুত তথ্য দিতে পারব।';
        }
      } else if (messageText) {
        aiReply = await callOpenRouterText(systemPrompt, messageText);
      }

      if (aiReply) {
        await sendFacebookMessage(page.page_access_token, senderId, aiReply);
        await pool.query(
          'INSERT INTO messages (page_id, sender_id, message_id, message_type, incoming_text, ai_reply) VALUES ($1, $2, $3, $4, $5, $6)',
          [pageId, senderId, messageId, msgType, messageText || `[${msgType}]`, aiReply]
        );
      }
    }
  } catch (err) {
    console.error('Webhook Error:', err.message);
  }
});

async function callOpenRouterText(systemPrompt, userText) {
  const response = await axios.post(
    'https://openrouter.ai/api/v1/chat/completions',
    {
      model: process.env.OPENROUTER_TEXT_MODEL,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userText }
      ]
    },
    {
      headers: {
        Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json'
      }
    }
  );
  return response.data.choices[0].message.content;
}

async function callOpenRouterVision(systemPrompt, imageUrl, promptText) {
  const response = await axios.post(
    'https://openrouter.ai/api/v1/chat/completions',
    {
      model: process.env.OPENROUTER_VISION_MODEL,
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
        Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json'
      }
    }
  );
  return response.data.choices[0].message.content;
}

async function sendFacebookMessage(pageAccessToken, recipientId, text) {
  await axios.post(
    `https://graph.facebook.com/v20.0/me/messages?access_token=${pageAccessToken}`,
    {
      recipient: { id: recipientId },
      message: { text }
    }
  );
}

app.get('/api/messages/:pageId', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM messages WHERE page_id = $1 ORDER BY created_at DESC LIMIT 50', [req.params.pageId]);
    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/products', async (req, res) => {
  const { page_id, name, price, description } = req.body;
  try {
    const result = await pool.query(
      'INSERT INTO products (page_id, name, price, description) VALUES ($1, $2, $3, $4) RETURNING *',
      [page_id, name, price, description]
    );
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));