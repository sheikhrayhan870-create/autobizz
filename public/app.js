let pages = [];
let activePageId = '';
let activeSenderId = '';
let inboxThreads = [];

const $ = (s) => document.querySelector(s);

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts
  });
  return res.json();
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderAvatar(url, name, size = 36) {
  if (url) {
    return `<img src="${escapeHtml(url)}" alt="" style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;flex-shrink:0;border:1px solid #e2e8f0" />`;
  }
  const initial = (name || 'F').trim().charAt(0).toUpperCase();
  return `<div style="width:${size}px;height:${size}px;border-radius:50%;background:#4f46e5;color:#fff;font-weight:700;font-size:${Math.round(size * 0.42)}px;display:flex;align-items:center;justify-content:center;flex-shrink:0">${escapeHtml(initial)}</div>`;
}

function updateActivePageLogo() {
  const sel = $('#pageSelect');
  if (!sel) return;
  let logoEl = $('#activePageLogo');
  if (!logoEl) {
    logoEl = document.createElement('img');
    logoEl.id = 'activePageLogo';
    logoEl.alt = '';
    logoEl.style.cssText = 'width:28px;height:28px;border-radius:50%;object-fit:cover;border:1px solid #e2e8f0;margin-right:6px;vertical-align:middle;display:none';
    sel.parentNode.insertBefore(logoEl, sel);
  }
  const activePage = pages.find((p) => String(p.page_id) === String(activePageId));
  if (activePage?.page_picture_url) {
    logoEl.src = activePage.page_picture_url;
    logoEl.style.display = 'inline-block';
  } else {
    logoEl.style.display = 'none';
  }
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

async function loadPages(preferredPageId = '') {
  pages = await api('/api/pages');
  const sel = $('#pageSelect');
  sel.innerHTML = pages
    .map((p) => `<option value="${escapeHtml(p.page_id)}">${escapeHtml(p.page_name || p.page_id)}</option>`)
    .join('');

  if (preferredPageId && pages.some((p) => String(p.page_id) === String(preferredPageId))) {
    activePageId = String(preferredPageId);
  } else if (!activePageId || !pages.some((p) => String(p.page_id) === String(activePageId))) {
    activePageId = pages[0]?.page_id ? String(pages[0].page_id) : '';
  }

  sel.value = activePageId;
  updateActivePageLogo();

  sel.onchange = () => {
    activePageId = sel.value;
    activeSenderId = '';
    updateActivePageLogo();
    refreshAll();
  };
  await refreshAll();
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
    .map((t) => `<li><span>${escapeHtml(t.tx_type)} — ${escapeHtml(t.description || '')}</span><strong>${t.amount_cr} CR</strong></li>`)
    .join('') || '<li>No transactions yet</li>';
}

async function loadInbox() {
  if (!activePageId) return;
  inboxThreads = await api(`/api/inbox?page_id=${encodeURIComponent(activePageId)}`);
  $('#threadList').innerHTML = inboxThreads
    .map((t) => {
      const paused = t.human_paused_until && new Date(t.human_paused_until) > new Date();
      const displayName = t.sender_name || 'Facebook Customer';
      const isSelected = String(t.sender_id) === String(activeSenderId);
      return `<div class="bubble" style="cursor:pointer;display:flex;align-items:center;gap:10px;${isSelected ? 'border:1px solid #4f46e5;background:#eef2ff' : ''}" onclick="openThread('${escapeHtml(t.sender_id)}')">
        ${renderAvatar(t.sender_avatar_url, displayName, 38)}
        <div style="min-width:0;flex:1">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            <strong style="font-size:14px">${escapeHtml(displayName)}</strong>
            ${paused ? '<small style="color:#b45309;font-weight:600">(AI Paused)</small>' : ''}
          </div>
          <div style="font-size:11px;color:#64748b">ID: ${escapeHtml(t.sender_id)}</div>
          <div style="font-size:13px;color:#334155;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px">${escapeHtml(t.incoming_text || '')}</div>
        </div>
      </div>`;
    })
    .join('') || '<p>No conversations yet.</p>';

  if (inboxThreads[0] && !activeSenderId) {
    openThread(inboxThreads[0].sender_id);
  }
}

window.openThread = async function (senderId) {
  activeSenderId = senderId;
  const thread = inboxThreads.find((t) => String(t.sender_id) === String(senderId));
  const displayName = thread?.sender_name || 'Facebook Customer';

  $('#activeSenderTitle').innerHTML = `
    <div style="display:flex;align-items:center;gap:10px">
      ${renderAvatar(thread?.sender_avatar_url, displayName, 36)}
      <div>
        <div style="font-size:15px;font-weight:700;line-height:1.2">${escapeHtml(displayName)}</div>
        <div style="font-size:11px;color:#64748b;font-weight:400">ID: ${escapeHtml(senderId)}</div>
      </div>
    </div>`;

  const msgs = await api(`/api/messages/${encodeURIComponent(activePageId)}`);
  const filtered = msgs.filter((m) => String(m.sender_id) === String(senderId)).reverse();
  $('#messageThread').innerHTML = filtered
    .map((m) => `
      <div class="bubble"><b>${escapeHtml(displayName)}:</b> ${escapeHtml(m.incoming_text || '')}</div>
      ${m.ai_reply ? `<div class="bubble ai"><b>${m.ai_reply === '[HUMAN_REPLY]' ? 'Human' : 'AI'}:</b> ${escapeHtml(m.ai_reply)}</div>` : ''}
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
        <td>${escapeHtml(o.customer_name)}</td>
        <td>${escapeHtml(o.phone)}</td>
        <td>${escapeHtml(o.address)}</td>
        <td>${escapeHtml(o.product_name)}</td>
        <td>${o.quantity}</td>
        <td>${o.amount}</td>
        <td>${escapeHtml(o.note || '')}</td>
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
  const page = pages.find((p) => String(p.page_id) === String(activePageId));
  if (page) {
    $('#systemPromptInput').value = page.system_prompt || '';
    $('#aiEnabledCheck').checked = page.ai_enabled !== false;
    $('#autoPauseCheck').checked = page.auto_pause_on_human !== false;
    $('#pauseMinutesInput').value = page.auto_pause_minutes || 60;
    $('#delaySecInput').value = page.reply_delay_seconds || 2;
  }
  const q = activePageId ? `?page_id=${encodeURIComponent(activePageId)}` : '';
  const prods = await api(`/api/products${q}`);
  $('#productList').innerHTML = prods
    .map((p) => `<li><span><b>${escapeHtml(p.name)}</b> — ${p.price} Tk</span><button class="btn danger" onclick="delProd(${p.id})">Delete</button></li>`)
    .join('');
}

$('#saveSettingsBtn').addEventListener('click', async () => {
  if (!activePageId) return;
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
  await loadPages(activePageId);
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
        <td>${escapeHtml(u.name)}</td>
        <td>${escapeHtml(u.email)}</td>
        <td>${escapeHtml(u.role)}</td>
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

async function initFacebookOnboarding() {
  const params = new URLSearchParams(window.location.search);
  const err = params.get('fb_error');
  const session = params.get('connect_session');

  if (err) {
    alert(`Facebook connect failed: ${err}`);
    history.replaceState({}, '', '/dashboard');
  }

  if (!session) return;

  const list = await api(`/api/facebook/selectable-pages?session=${encodeURIComponent(session)}`);
  if (list.error) {
    alert(list.error);
    history.replaceState({}, '', '/dashboard');
    return;
  }

  const modal = $('#fbConnectModal');
  const box = $('#fbPagesList');
  box.innerHTML = (list || [])
    .map((p) => `<label style="display:flex;align-items:center;gap:10px;padding:6px 4px;border-bottom:1px solid #f1f5f9">
      <input type="checkbox" value="${escapeHtml(p.id)}" checked />
      ${renderAvatar(p.picture_url, p.name, 30)}
      <span><strong>${escapeHtml(p.name)}</strong> <small style="color:#64748b">(${escapeHtml(p.id)})</small></span>
    </label>`)
    .join('') || '<p>No pages found.</p>';

  modal.classList.remove('hidden');

  $('#closeFbModal').onclick = () => {
    modal.classList.add('hidden');
    history.replaceState({}, '', '/dashboard');
  };

  $('#confirmFbConnect').onclick = async () => {
    const page_ids = [...box.querySelectorAll('input:checked')].map((i) => i.value);
    if (!page_ids.length) {
      alert('Select at least one page.');
      return;
    }
    const res = await api('/api/facebook/connect-pages', {
      method: 'POST',
      body: JSON.stringify({ session, page_ids })
    });
    if (res.ok) {
      modal.classList.add('hidden');
      history.replaceState({}, '', '/dashboard');
      alert('Successfully connected Facebook!');
      const firstConnected = res.connected?.[0]?.page_id || '';
      await loadPages(firstConnected);
    } else {
      alert(res.error || 'Failed to connect page');
    }
  };
}

initTabs();
loadPages().then(initFacebookOnboarding);
