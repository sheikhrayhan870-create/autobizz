let pages = [];
let activePageId = '';
let activeSenderId = '';

const $ = (s) => document.querySelector(s);

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts
  });
  return res.json();
}

function initTabs() {
  document.querySelectorAll('.tabs button').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tabs button').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $(`#tab-${btn.dataset.tab}`).classList.add('active');
      if (btn.dataset.tab === 'super') loadSuperAdmin();
    });
  });
}

async function loadPages() {
  pages = await api('/api/pages');
  const sel = $('#pageSelect');
  sel.innerHTML = pages.map((p) => `<option value="${p.page_id}">${p.page_name || p.page_id}</option>`).join('');
  activePageId = pages[0]?.page_id || '';
  sel.addEventListener('change', () => {
    activePageId = sel.value;
    refreshAll();
  });
  refreshAll();
}

async function refreshAll() {
  await Promise.all([loadOverview(), loadInbox(), loadOrders(), loadAiAndProducts()]);
}

async function loadOverview() {
  const q = activePageId ? `?page_id=${encodeURIComponent(activePageId)}` : '';
  const d = await api(`/api/dashboard/overview${q}`);
  const cards = [
    ['Total Conversations', d.total_conversations],
    ['AI Replies', d.ai_replies],
    ['Customer Messages', d.customer_messages],
    ['Human Replies', d.human_replies],
    ['Orders Captured', d.orders_captured],
    ['Automation Rate', `${d.automation_rate} %`],
    ['Credits Used', `${Number(d.credits_used).toFixed(2)} CR`],
    ['Cost per Conversation', `${Number(d.cost_per_conversation).toFixed(2)} CR`]
  ];
  $('#kpiGrid').innerHTML = cards
    .map(([l, v]) => `<div class="card"><div class="kpi-label">${l}</div><div class="kpi-val">${v ?? 0}</div></div>`)
    .join('');

  const max = Math.max(1, ...(d.workload || []).map((w) => w.total_msgs));
  $('#workloadBars').innerHTML = (d.workload || [])
    .map((w) => `<div class="bar-col"><div class="bar" style="height:${Math.round((w.total_msgs / max) * 140)}px"></div><span>${w.day}</span></div>`)
    .join('');

  $('#txList').innerHTML = (d.credit_transactions || [])
    .map((t) => `<li><span>${t.tx_type} — ${t.description || ''}</span><strong>${t.amount_cr} CR</strong></li>`)
    .join('') || '<li>No transactions yet</li>';
}

async function loadInbox() {
  if (!activePageId) return;
  const threads = await api(`/api/inbox?page_id=${encodeURIComponent(activePageId)}`);
  $('#threadList').innerHTML = threads
    .map((t) => {
      const paused = t.human_paused_until && new Date(t.human_paused_until) > new Date();
      return `<div class="bubble" style="cursor:pointer" onclick="openThread('${t.sender_id}')">
        <strong>${t.sender_id}</strong> ${paused ? '<small>(Human Paused)</small>' : ''}
        <div>${t.incoming_text || ''}</div>
      </div>`;
    })
    .join('') || '<p>No conversations yet.</p>';
  if (threads[0] && !activeSenderId) openThread(threads[0].sender_id);
}

window.openThread = async function (senderId) {
  activeSenderId = senderId;
  $('#activeSenderTitle').textContent = `Sender: ${senderId}`;
  const msgs = await api(`/api/messages/${encodeURIComponent(activePageId)}`);
  const filtered = msgs.filter((m) => m.sender_id === senderId).reverse();
  $('#messageThread').innerHTML = filtered
    .map((m) => `
      <div class="bubble"><b>Customer:</b> ${m.incoming_text || ''}</div>
      ${m.ai_reply ? `<div class="bubble ai"><b>${m.ai_reply === '[HUMAN_REPLY]' ? 'Human' : 'AI'}:</b> ${m.ai_reply}</div>` : ''}
    `)
    .join('');
};

$('#pauseAiBtn').addEventListener('click', async () => {
  if (!activeSenderId) return;
  await api('/api/inbox/toggle-ai', {
    method: 'POST',
    body: JSON.stringify({ page_id: activePageId, sender_id: activeSenderId, pause_minutes: 60, enable_ai: false })
  });
  loadInbox();
});

$('#resumeAiBtn').addEventListener('click', async () => {
  if (!activeSenderId) return;
  await api('/api/inbox/toggle-ai', {
    method: 'POST',
    body: JSON.stringify({ page_id: activePageId, sender_id: activeSenderId, enable_ai: true })
  });
  loadInbox();
});

$('#humanReplyForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!activeSenderId) return;
  const text = $('#humanReplyInput').value.trim();
  if (!text) return;
  await api('/api/inbox/reply', {
    method: 'POST',
    body: JSON.stringify({ page_id: activePageId, sender_id: activeSenderId, text })
  });
  $('#humanReplyInput').value = '';
  openThread(activeSenderId);
});

async function loadOrders() {
  const q = activePageId ? `?page_id=${encodeURIComponent(activePageId)}` : '';
  const orders = await api(`/api/orders${q}`);
  $('#ordersBody').innerHTML = orders
    .map((o) => `
      <tr>
        <td><button class="btn danger" onclick="cancelOrder(${o.id})" ${o.is_cancelled ? 'disabled' : ''}>Cancel</button></td>
        <td>${o.id}</td>
        <td>${new Date(o.order_time || o.created_at).toLocaleString()}</td>
        <td>
          <select onchange="updateOrderStatus(${o.id}, this.value)">
            ${['Pending', 'Confirmed', 'Shipped', 'Cancelled']
              .map((s) => `<option ${o.status === s ? 'selected' : ''}>${s}</option>`)
              .join('')}
          </select>
        </td>
        <td>${o.customer_name}</td>
        <td>${o.phone}</td>
        <td>${o.address}</td>
        <td>${o.product_name}</td>
        <td>${o.quantity}</td>
        <td>${o.amount}</td>
        <td>${o.note || ''}</td>
        <td>${o.is_cancelled ? 'Yes' : 'No'}</td>
      </tr>
    `)
    .join('');
}

window.updateOrderStatus = async (id, status) => {
  await api(`/api/orders/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status }) });
  loadOrders();
};

window.cancelOrder = async (id) => {
  await api(`/api/orders/${id}/cancel`, { method: 'POST' });
  loadOrders();
  loadOverview();
};

$('#newOrderToggle').addEventListener('click', () => $('#orderForm').classList.toggle('hidden'));
$('#orderForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const payload = Object.fromEntries(fd.entries());
  payload.page_id = activePageId;
  await api('/api/orders', { method: 'POST', body: JSON.stringify(payload) });
  e.target.reset();
  $('#orderForm').classList.add('hidden');
  loadOrders();
  loadOverview();
});

async function loadAiAndProducts() {
  const page = pages.find((p) => p.page_id === activePageId);
  if (page) {
    $('#systemPromptInput').value = page.system_prompt || '';
    $('#aiEnabledCheck').checked = page.ai_enabled !== false;
    $('#autoPauseCheck').checked = page.auto_pause_on_human !== false;
    $('#pauseMinutesInput').value = page.auto_pause_minutes || 60;
    $('#delaySecInput').value = page.reply_delay_seconds || 2;
  }
  const prods = await api(`/api/products?page_id=${encodeURIComponent(activePageId)}`);
  $('#productList').innerHTML = prods
    .map((p) => `<li><span><b>${p.name}</b> — ${p.price} Tk</span><button class="btn danger" onclick="delProd(${p.id})">Delete</button></li>`)
    .join('');
}

$('#saveSettingsBtn').addEventListener('click', async () => {
  await api(`/api/pages/${encodeURIComponent(activePageId)}/settings`, {
    method: 'PUT',
    body: JSON.stringify({
      system_prompt: $('#systemPromptInput').value,
      ai_enabled: $('#aiEnabledCheck').checked,
      auto_pause_on_human: $('#autoPauseCheck').checked,
      auto_pause_minutes: Number($('#pauseMinutesInput').value || 60),
      reply_delay_seconds: Number($('#delaySecInput').value || 2)
    })
  });
  await loadPages();
});

$('#productForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const payload = Object.fromEntries(fd.entries());
  payload.page_id = activePageId;
  await api('/api/products', { method: 'POST', body: JSON.stringify(payload) });
  e.target.reset();
  loadAiAndProducts();
});

window.delProd = async (id) => {
  await api(`/api/products/${id}`, { method: 'DELETE' });
  loadAiAndProducts();
};

async function loadSuperAdmin() {
  const users = await api('/api/admin/users');
  $('#usersBody').innerHTML = users
    .map((u) => `
      <tr>
        <td>${u.name}</td>
        <td>${u.email}</td>
        <td>${u.role}</td>
        <td>${u.credits_balance}</td>
        <td>${u.is_active ? 'Active' : 'Disabled'}</td>
        <td class="row-gap">
          <input id="cr-${u.id}" type="number" value="50" style="width:80px" />
          <button class="btn ok" onclick="topupUser('${u.id}')">+CR</button>
          <button class="btn" onclick="toggleUser('${u.id}', ${!u.is_active})">${u.is_active ? 'Disable' : 'Enable'}</button>
        </td>
      </tr>
    `)
    .join('');
}

window.topupUser = async (id) => {
  const amt = Number($(`#cr-${id}`).value || 0);
  await api('/api/admin/credits', { method: 'POST', body: JSON.stringify({ user_id: id, amount_cr: amt }) });
  loadSuperAdmin();
};

window.toggleUser = async (id, is_active) => {
  await api(`/api/admin/users/${id}/status`, { method: 'PATCH', body: JSON.stringify({ is_active }) });
  loadSuperAdmin();
};

initTabs();
loadPages();
