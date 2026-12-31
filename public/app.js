let pages = [];
let activePageId = null;
let threads = [];
let activeSenderId = null;
let currentOwnerId = '';

function setAvatar(imgEl, fallbackEl, url, label) {
  const initial = (label || 'F').trim().charAt(0).toUpperCase() || 'F';
  if (fallbackEl) fallbackEl.textContent = initial;
  if (!imgEl) return;

  if (url) {
    imgEl.src = url;
    imgEl.style.display = 'inline-block';
    if (fallbackEl) fallbackEl.style.display = 'none';
    imgEl.onerror = () => {
      imgEl.style.display = 'none';
      if (fallbackEl) fallbackEl.style.display = 'inline-flex';
    };
  } else {
    imgEl.style.display = 'none';
    if (fallbackEl) fallbackEl.style.display = 'inline-flex';
  }
}

function renderActivePageLogo() {
  const page = pages.find((p) => String(p.page_id) === String(activePageId));
  const logoEl = document.getElementById('activePageLogo');
  const subEl = document.getElementById('creditSub');

  if (logoEl) {
    if (page?.page_picture_url) {
      logoEl.src = page.page_picture_url;
      logoEl.style.display = 'inline-block';
      logoEl.onerror = () => {
        logoEl.style.display = 'none';
      };
    } else {
      logoEl.removeAttribute('src');
      logoEl.style.display = 'none';
    }
  }

  if (subEl && page) {
    subEl.textContent = `${page.page_name || 'Page'} · ID: ${page.page_id}`;
  }

  const balEl = document.getElementById('creditBalance');
  if (balEl && page?.credits_balance !== undefined && page?.credits_balance !== null) {
    balEl.textContent = Number(page.credits_balance).toFixed(1);
  }
}

function switchTab(tabName) {
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });

  document.querySelectorAll('.tab-panel').forEach((panel) => {
    const isMatch = panel.id === `tab-${tabName}`;
    panel.classList.toggle('active', isMatch);
    panel.style.display = isMatch
      ? panel.classList.contains('inbox-grid')
        ? 'grid'
        : 'block'
      : 'none';
  });

  if (tabName === 'inbox') loadInbox();
  if (tabName === 'orders') loadOrders();
  if (tabName === 'overview') loadOverview();
  if (tabName === 'products') loadProducts();
  if (tabName === 'settings') renderSettings();
  if (tabName === 'admin') loadAdminUsers();
}

async function loadMe() {
  try {
    const res = await fetch('/api/auth/me');
    if (res.ok) {
      const data = await res.json();
      currentOwnerId = data.user?.id || '';
      const subEl = document.getElementById('creditSub');
      if (subEl && data.user?.email) subEl.textContent = data.user.email;
    }
  } catch (_) {}
}

async function loadPages() {
  try {
    const res = await fetch('/api/pages');
    pages = await res.json();
    const sel = document.getElementById('pageSelect');
    sel.innerHTML = '';

    if (!Array.isArray(pages) || pages.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'No page connected';
      sel.appendChild(opt);
      activePageId = null;
      renderActivePageLogo();
      return;
    }

    pages.forEach((p) => {
      const opt = document.createElement('option');
      opt.value = p.page_id;
      opt.textContent = p.page_name || p.page_id;
      sel.appendChild(opt);
    });

    if (!activePageId || !pages.some((p) => String(p.page_id) === String(activePageId))) {
      activePageId = pages[0].page_id;
    }
    sel.value = activePageId;

    renderActivePageLogo();
    await loadInbox();
  } catch (err) {
    console.error('loadPages error:', err);
  }
}

function renderThreads() {
  const q = (document.getElementById('threadSearch')?.value || '').toLowerCase();
  const listEl = document.getElementById('conversationList');
  const filtered = (threads || []).filter(
    (t) =>
      String(t.sender_name || '').toLowerCase().includes(q) ||
      String(t.sender_id || '').toLowerCase().includes(q) ||
      String(t.incoming_text || '').toLowerCase().includes(q)
  );

  document.getElementById('threadCount').textContent = String(filtered.length);
  listEl.innerHTML = '';

  filtered.forEach((t) => {
    const title = t.sender_name || 'Facebook Customer';
    const item = document.createElement('div');
    item.className = `thread-item ${String(t.sender_id) === String(activeSenderId) ? 'active' : ''}`;
    item.innerHTML = `
      <img class="avatar t-img" src="${t.sender_avatar_url || ''}" style="${t.sender_avatar_url ? '' : 'display:none'}" />
      <div class="avatar-fallback t-fb" style="${t.sender_avatar_url ? 'display:none' : ''}">${title.charAt(0).toUpperCase()}</div>
      <div style="min-width:0;flex:1">
        <div class="customer-name">${title}</div>
        <div class="customer-sub">ID: <strong>${t.sender_id}</strong> ${t.window_open === false ? '· 24h expired' : ''}</div>
        <div class="customer-sub" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${t.incoming_text || t.ai_reply || ''}</div>
      </div>
    `;
    const img = item.querySelector('.t-img');
    const fb = item.querySelector('.t-fb');
    img.onerror = () => {
      img.style.display = 'none';
      fb.style.display = 'inline-flex';
    };
    item.onclick = () => selectThread(t.sender_id);
    listEl.appendChild(item);
  });
}

function renderChatHeader(thread) {
  if (!thread) return;
  const name = thread.sender_name || 'Facebook Customer';
  document.getElementById('activeCustomerName').textContent = name;
  document.getElementById('activeCustomerId').textContent = `ID: ${thread.sender_id}`;
  setAvatar(
    document.getElementById('activeCustomerAvatar'),
    document.getElementById('activeCustomerFallback'),
    thread.sender_avatar_url,
    name
  );
}

async function loadInbox() {
  if (!activePageId) return;
  try {
    const res = await fetch(`/api/inbox?page_id=${encodeURIComponent(activePageId)}`);
    threads = await res.json();
    if (!Array.isArray(threads)) threads = [];
    renderThreads();
    if (threads.length > 0) {
      const target =
        threads.find((t) => String(t.sender_id) === String(activeSenderId)) || threads[0];
      await selectThread(target.sender_id);
    }
  } catch (err) {
    console.error('loadInbox error:', err);
  }
}

async function selectThread(senderId) {
  activeSenderId = senderId;
  renderThreads();
  const thread = threads.find((t) => String(t.sender_id) === String(senderId));
  renderChatHeader(thread);

  try {
    const res = await fetch(`/api/messages/${encodeURIComponent(activePageId)}`);
    const rows = await res.json();
    const msgs = (Array.isArray(rows) ? rows : [])
      .filter((m) => String(m.sender_id) === String(senderId))
      .reverse();

    const box = document.getElementById('messageThread');
    box.innerHTML = '';
    msgs.forEach((m) => {
      if (m.incoming_text) {
        const d = document.createElement('div');
        d.className = 'bubble in';
        d.textContent = m.incoming_text;
        box.appendChild(d);
      }
      if (m.ai_reply) {
        const d = document.createElement('div');
        d.className = m.ai_reply === '[HUMAN_REPLY]' ? 'bubble human' : 'bubble ai';
        d.textContent = m.ai_reply === '[HUMAN_REPLY]' ? m.incoming_text || 'Human reply' : m.ai_reply;
        box.appendChild(d);
      }
    });
    box.scrollTop = box.scrollHeight;
  } catch (err) {
    console.error('selectThread error:', err);
  }
}

async function toggleAi(enableAi) {
  if (!activePageId || !activeSenderId) return;
  await fetch('/api/inbox/toggle-ai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      page_id: activePageId,
      sender_id: activeSenderId,
      pause_minutes: 60,
      enable_ai: enableAi
    })
  });
  await loadInbox();
}

async function loadOrders() {
  const q = activePageId ? `?page_id=${encodeURIComponent(activePageId)}` : '';
  const res = await fetch(`/api/orders${q}`);
  const rows = await res.json();
  const wrap = document.getElementById('ordersTableWrap');
  if (!Array.isArray(rows) || rows.length === 0) {
    wrap.innerHTML = '<p>No orders yet.</p>';
    return;
  }
  wrap.innerHTML = `
    <table style="width:100%;border-collapse:collapse">
      <thead><tr><th>ID</th><th>Customer</th><th>Phone</th><th>Product</th><th>Amount</th><th>Status</th></tr></thead>
      <tbody>
        ${rows.map((o) => `<tr><td>#${o.id}</td><td>${o.customer_name || ''}</td><td>${o.phone || ''}</td><td>${o.product_name || ''}</td><td>৳${o.amount || 0}</td><td>${o.status || 'New'}</td></tr>`).join('')}
      </tbody>
    </table>
  `;
}

async function loadOverview() {
  const q = activePageId ? `?page_id=${encodeURIComponent(activePageId)}` : '';
  const res = await fetch(`/api/dashboard/overview${q}`);
  const d = await res.json();
  document.getElementById('overviewStats').innerHTML = `
    <p>Conversations: <strong>${d.total_conversations ?? 0}</strong></p>
    <p>AI Replies: <strong>${d.ai_replies ?? 0}</strong></p>
    <p>Orders: <strong>${d.orders_captured ?? 0}</strong></p>
    <p>Automation Rate: <strong>${d.automation_rate ?? 0}%</strong></p>
  `;
}

async function loadProducts() {
  const q = activePageId ? `?page_id=${encodeURIComponent(activePageId)}` : '';
  const res = await fetch(`/api/products${q}`);
  const rows = await res.json();
  document.getElementById('productsWrap').innerHTML =
    (Array.isArray(rows) ? rows : [])
      .map((p) => `<div style="padding:8px 0;border-bottom:1px solid #e2e8f0"><strong>${p.name}</strong> — ৳${p.price}</div>`)
      .join('') || '<p>No products yet.</p>';
}

function renderSettings() {
  const page = pages.find((p) => String(p.page_id) === String(activePageId));
  const wrap = document.getElementById('settingsWrap');
  if (!page) {
    wrap.innerHTML = '<p>Connect a page first.</p>';
    return;
  }
  wrap.innerHTML = `
    <label>System Prompt</label>
    <textarea id="promptInput" rows="6" style="width:100%;margin:8px 0;padding:10px">${page.system_prompt || ''}</textarea>
    <button id="savePromptBtn" class="btn-send" type="button">Save Settings</button>
  `;
  document.getElementById('savePromptBtn').onclick = async () => {
    await fetch(`/api/pages/${encodeURIComponent(activePageId)}/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ system_prompt: document.getElementById('promptInput').value })
    });
    await loadPages();
  };
}

async function loadAdminUsers() {
  const res = await fetch('/api/admin/users');
  const rows = await res.json();
  document.getElementById('adminWrap').innerHTML =
    (Array.isArray(rows) ? rows : [])
      .map((u) => `<div style="padding:8px 0;border-bottom:1px solid #e2e8f0">${u.email} — Credits: <strong>${u.credits_balance}</strong></div>`)
      .join('') || '<p>No users.</p>';
}

document.addEventListener('DOMContentLoaded', async () => {
  switchTab('inbox');

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.getElementById('pageSelect').addEventListener('change', (e) => {
    activePageId = e.target.value;
    activeSenderId = null;
    renderActivePageLogo();
    loadInbox();
  });

  document.getElementById('threadSearch').addEventListener('input', renderThreads);

  document.getElementById('connectPageBtn').addEventListener('click', () => {
    const q = currentOwnerId ? `?owner_id=${encodeURIComponent(currentOwnerId)}` : '';
    window.location.href = `/auth/facebook${q}`;
  });

  document.getElementById('pauseAiBtn').addEventListener('click', () => toggleAi(false));
  document.getElementById('enableAiBtn').addEventListener('click', () => toggleAi(true));

  document.getElementById('replyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('replyInput');
    const text = input.value.trim();
    if (!text || !activePageId || !activeSenderId) return;

    await fetch('/api/inbox/reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page_id: activePageId, sender_id: activeSenderId, text })
    });
    input.value = '';
    await selectThread(activeSenderId);
  });

  await loadMe();
  await loadPages();
});
