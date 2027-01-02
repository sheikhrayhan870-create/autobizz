let pages = [];
let activePageId = null;
let threads = [];
let activeSenderId = null;
let currentOwnerId = '';
let currentProducts = [];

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

async function handleConfirmAndBook(orderId) {
  try {
    const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/confirm-and-book`, {
      method: 'POST'
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Confirm & Book failed');

    if (data.booked) {
      alert(`Confirmed & Booked! Tracking: ${data.order?.courier_tracking_code || 'Pending'}`);
    } else {
      alert(data.message || `Order #${orderId} confirmed.`);
    }
    await loadOrders();
  } catch (err) {
    alert(err.message);
    await loadOrders();
  }
}

async function handleCancelOrder(orderId) {
  if (!confirm(`অর্ডার #${orderId} ক্যান্সেল করতে চান?`)) return;
  try {
    const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
      method: 'POST'
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Cancel failed');
    await loadOrders();
  } catch (err) {
    alert(err.message);
  }
}

async function handleStatusChange(orderId, newStatus) {
  try {
    const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: newStatus })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Status update failed');

    if (newStatus === 'Confirmed') {
      if (data.booked || data.courier_tracking_code) {
        alert(`Confirmed & Steadfast Booked! Tracking: ${data.courier_tracking_code || 'Pending'}`);
      } else if (data.booking_message) {
        alert(data.booking_message);
      }
    }
    await loadOrders();
  } catch (err) {
    alert(err.message);
    await loadOrders();
  }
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

  const statuses = ['Pending', 'Confirmed', 'Booked', 'Holding', 'Shipped', 'Delivered', 'Returned', 'Cancelled'];

  wrap.innerHTML = `
    <table class="orders-table">
      <thead>
        <tr>
          <th>Actions</th>
          <th>ID</th>
          <th>Customer</th>
          <th>Phone</th>
          <th>Product</th>
          <th>Amount</th>
          <th>Status</th>
          <th>Courier</th>
        </tr>
      </thead>
      <tbody>
        ${rows.map((o) => {
          const isCancelled = Boolean(o.is_cancelled) || o.status === 'Cancelled';
          const isBooked = Boolean(o.courier_tracking_code) || o.status === 'Booked';
          const isConfirmed = o.status === 'Confirmed';

          const actionLabel = isBooked
            ? 'Booked'
            : isConfirmed
              ? 'Retry Book'
              : 'Confirm & Book';

          const courierText = isBooked
            ? `${o.courier_provider || 'steadfast'}: ${o.courier_tracking_code} (${o.courier_status || 'booked'})`
            : o.courier_status === 'Booking Failed'
              ? 'Booking Failed'
              : 'Not booked';

          const currentStatus = statuses.includes(o.status) ? o.status : (o.status === 'Pending Confirm' ? 'Pending' : 'Pending');
          const statusOptions = statuses
            .map((s) => `<option value="${s}" ${currentStatus === s ? 'selected' : ''}>${s}</option>`)
            .join('');

          return `
            <tr>
              <td>
                <div class="action-row">
                  <button
                    type="button"
                    class="btn-sm"
                    ${isCancelled || isBooked ? 'disabled' : ''}
                    onclick="handleConfirmAndBook(${o.id})"
                  >
                    ${actionLabel}
                  </button>
                  <button
                    type="button"
                    class="btn-sm"
                    ${isCancelled || isBooked ? 'disabled' : ''}
                    onclick="handleCancelOrder(${o.id})"
                  >
                    Cancel
                  </button>
                </div>
              </td>
              <td>#${o.id}</td>
              <td>${o.customer_name || ''}</td>
              <td>${o.phone || ''}</td>
              <td>${o.product_name || ''}</td>
              <td>৳${o.amount || 0}</td>
              <td>
                <select class="status-select" onchange="handleStatusChange(${o.id}, this.value)">
                  ${statusOptions}
                </select>
              </td>
              <td><div class="courier-meta">${courierText}</div></td>
            </tr>
          `;
        }).join('')}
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

function stockBadge(qty) {
  const n = Number(qty ?? 0);
  if (n <= 0) return `<span class="pill pill-out">Out of Stock (0)</span>`;
  if (n <= 5) return `<span class="pill pill-low">Low Stock (${n})</span>`;
  return `<span class="pill pill-ok">In Stock (${n})</span>`;
}

async function handleAdjustStock(productId, delta) {
  const p = currentProducts.find((x) => Number(x.id) === Number(productId));
  if (!p) return;
  const nextStock = Math.max(0, Number(p.stock_qty ?? 0) + Number(delta));
  const res = await fetch(`/api/products/${encodeURIComponent(productId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stock_qty: nextStock })
  });
  if (res.ok) await loadProducts();
}

async function handleSetStock(productId) {
  const p = currentProducts.find((x) => Number(x.id) === Number(productId));
  if (!p) return;
  const input = prompt(`"${p.name}" এর নতুন Stock Qty দিন:`, String(p.stock_qty ?? 0));
  if (input === null) return;
  const stockQty = Math.max(0, Number(input));
  const res = await fetch(`/api/products/${encodeURIComponent(productId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stock_qty: stockQty })
  });
  if (res.ok) await loadProducts();
}

async function handleDeleteProduct(productId) {
  if (!confirm('এই প্রোডাক্টটি ডিলিট করতে চান?')) return;
  const res = await fetch(`/api/products/${encodeURIComponent(productId)}`, { method: 'DELETE' });
  if (res.ok) await loadProducts();
}

async function loadProducts() {
  const wrap = document.getElementById('productsWrap');
  if (!activePageId) {
    wrap.innerHTML = '<p>Connect/select a page first.</p>';
    return;
  }

  const q = `?page_id=${encodeURIComponent(activePageId)}`;
  const res = await fetch(`/api/products${q}`);
  const rows = await res.json();
  currentProducts = Array.isArray(rows) ? rows : [];

  const listHtml = currentProducts.length
    ? currentProducts
        .map((p) => `
          <div class="product-card">
            <div class="product-left">
              <img class="product-thumb" src="${p.image_url || ''}" alt="${p.name || ''}" onerror="this.style.display='none'" />
              <div>
                <div>
                  <strong>${p.name || ''}</strong>
                  ${p.sku ? `<span class="pill pill-sku">SKU: ${p.sku}</span>` : ''}
                  ${stockBadge(p.stock_qty)}
                </div>
                <div style="font-size:13px;color:#475569;margin-top:3px">
                  ৳${Number(p.price || 0)} ${p.description ? `· ${p.description}` : ''}
                </div>
              </div>
            </div>
            <div class="action-row">
              <button type="button" class="btn-sm" onclick="handleAdjustStock(${p.id}, -1)">-1</button>
              <button type="button" class="btn-sm" onclick="handleAdjustStock(${p.id}, 1)">+1</button>
              <button type="button" class="btn-sm" onclick="handleSetStock(${p.id})">Edit Stock</button>
              <button type="button" class="btn-sm" style="color:#dc2626;border-color:#fecaca" onclick="handleDeleteProduct(${p.id})">Delete</button>
            </div>
          </div>
        `)
        .join('')
    : '<p>No products yet.</p>';

  wrap.innerHTML = `
    <form id="addProductForm" class="product-form-grid">
      <div class="field-group" style="margin:0">
        <label for="prodName">Product Name *</label>
        <input id="prodName" type="text" required placeholder="e.g. Premium Hoodie" />
      </div>
      <div class="field-group" style="margin:0">
        <label for="prodSku">SKU</label>
        <input id="prodSku" type="text" placeholder="e.g. HD-BLK-L" />
      </div>
      <div class="field-group" style="margin:0">
        <label for="prodPrice">Price (৳) *</label>
        <input id="prodPrice" type="number" min="0" required placeholder="1250" />
      </div>
      <div class="field-group" style="margin:0">
        <label for="prodStock">Stock Qty *</label>
        <input id="prodStock" type="number" min="0" value="10" required />
      </div>
      <div class="field-group" style="margin:0">
        <label for="prodImage">Image URL</label>
        <input id="prodImage" type="url" placeholder="https://..." />
      </div>
      <div class="field-group" style="margin:0">
        <label for="prodDesc">Description</label>
        <input id="prodDesc" type="text" placeholder="Fabric, size, offer..." />
      </div>
      <div style="grid-column:1/-1;display:flex;justify-content:flex-end">
        <button type="submit" class="btn-send">+ Add Product</button>
      </div>
    </form>
    <div id="productsList">${listHtml}</div>
  `;

  document.getElementById('addProductForm').onsubmit = async (e) => {
    e.preventDefault();
    const payload = {
      page_id: activePageId,
      name: document.getElementById('prodName').value.trim(),
      sku: document.getElementById('prodSku').value.trim() || null,
      price: Number(document.getElementById('prodPrice').value || 0),
      stock_qty: Math.max(0, Number(document.getElementById('prodStock').value || 0)),
      image_url: document.getElementById('prodImage').value.trim() || null,
      description: document.getElementById('prodDesc').value.trim()
    };
    const r = await fetch('/api/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await r.json();
    if (!r.ok) {
      alert(data.error || 'Failed to add product');
      return;
    }
    await loadProducts();
  };
}

function renderSettings() {
  const page = pages.find((p) => String(p.page_id) === String(activePageId));
  const wrap = document.getElementById('settingsWrap');
  if (!page) {
    wrap.innerHTML = '<p>Connect a page first.</p>';
    return;
  }

  const isConnected = Boolean(page.courier_api_key && page.courier_secret_key);
  const insideCharge = page.inside_dhaka_charge ?? 60;
  const outsideCharge = page.outside_dhaka_charge ?? 120;

  wrap.innerHTML = `
    <div class="field-group">
      <label for="promptInput">System Prompt</label>
      <textarea id="promptInput" rows="6" style="width:100%;margin:6px 0 12px;padding:10px;border:1px solid #cbd5e1;border-radius:8px">${page.system_prompt || ''}</textarea>
    </div>

    <div class="settings-grid">
      <div class="field-group">
        <label for="insideDhakaCharge">Inside Dhaka Delivery Charge (৳)</label>
        <input id="insideDhakaCharge" type="number" min="0" value="${insideCharge}" />
      </div>
      <div class="field-group">
        <label for="outsideDhakaCharge">Outside Dhaka Delivery Charge (৳)</label>
        <input id="outsideDhakaCharge" type="number" min="0" value="${outsideCharge}" />
      </div>
    </div>

    <div style="border:1px solid #fecaca;border-radius:10px;padding:14px;margin:12px 0;background:#fef2f2">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
        <div>
          <strong style="font-size:15px;color:#991b1b">Facebook Page Connection</strong>
          <div style="font-size:13px;color:#7f1d1d;margin-top:2px">
            ${page.page_name || page.page_id} (${page.is_active ? 'Active' : 'Disconnected'})
          </div>
        </div>
        <button id="disconnectPageBtn" class="btn-sm" type="button" style="border-color:#dc2626;color:#dc2626">
          Disconnect Page
        </button>
      </div>
    </div>

    <div style="border:1px solid #e2e8f0;border-radius:10px;padding:14px;margin:12px 0;background:#f8fafc">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
        <div>
          <strong style="font-size:15px">Steadfast Courier</strong>
          <div style="font-size:13px;color:#475569;margin-top:2px">
            Status: <strong>${isConnected ? 'Connected' : 'Not Connected'}</strong>
          </div>
        </div>
        <div style="display:flex;gap:8px">
          <button id="openSteadfastModalBtn" class="btn-outline" type="button">
            ${isConnected ? 'Update Connection' : 'Connect Steadfast'}
          </button>
          ${isConnected ? '<button id="disconnectSteadfastBtn" class="btn-sm" type="button">Disconnect</button>' : ''}
        </div>
      </div>

      <label style="display:flex;align-items:center;gap:8px;margin-top:12px;font-size:14px">
        <input id="courierAutoBook" type="checkbox" ${page.courier_auto_book ? 'checked' : ''} />
        <span>Auto-book confirmed COD orders on Steadfast</span>
      </label>
    </div>

    <button id="savePromptBtn" class="btn-send" type="button">Save Settings</button>
    <div id="settingsStatus" class="status-msg"></div>

    <div id="steadfastModal" style="display:none;position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:9999;align-items:center;justify-content:center;padding:16px">
      <div style="background:#fff;color:#0f172a;width:100%;max-width:420px;border-radius:12px;padding:20px">
        <h3 style="margin:0 0 8px">Connect Steadfast</h3>
        <p style="margin:0 0 12px;font-size:13px;color:#475569">Enter your Steadfast merchant credentials to enable parcel booking.</p>
        <div class="field-group" style="margin-bottom:10px">
          <label for="modalApiKey">API Key</label>
          <input id="modalApiKey" type="password" placeholder="Steadfast API Key" autocomplete="off" />
        </div>
        <div class="field-group" style="margin-bottom:14px">
          <label for="modalSecretKey">Secret Key</label>
          <input id="modalSecretKey" type="password" placeholder="Steadfast Secret Key" autocomplete="off" />
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button id="cancelSteadfastModalBtn" class="btn-outline" type="button">Cancel</button>
          <button id="saveSteadfastModalBtn" class="btn-send" type="button">Save & Connect</button>
        </div>
      </div>
    </div>
  `;

  const statusEl = document.getElementById('settingsStatus');
  const modal = document.getElementById('steadfastModal');

  document.getElementById('openSteadfastModalBtn').onclick = () => {
    document.getElementById('modalApiKey').value = '';
    document.getElementById('modalSecretKey').value = '';
    modal.style.display = 'flex';
  };
  document.getElementById('cancelSteadfastModalBtn').onclick = () => {
    modal.style.display = 'none';
  };

  document.getElementById('saveSteadfastModalBtn').onclick = async () => {
    const apiKey = document.getElementById('modalApiKey').value.trim();
    const secretKey = document.getElementById('modalSecretKey').value.trim();
    if (!apiKey || !secretKey) {
      alert('API Key এবং Secret Key দুটিই দিন।');
      return;
    }
    const res = await fetch(`/api/pages/${encodeURIComponent(activePageId)}/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        courier_provider: 'steadfast',
        courier_api_key: apiKey,
        courier_secret_key: secretKey
      })
    });
    if (!res.ok) {
      alert('Connection failed');
      return;
    }
    modal.style.display = 'none';
    await loadPages();
    renderSettings();
  };

  const disconnectPageBtn = document.getElementById('disconnectPageBtn');
  if (disconnectPageBtn) {
    disconnectPageBtn.onclick = async () => {
      if (!confirm(`"${page.page_name || page.page_id}" পেজটি ডিসকানেক্ট করতে চান?`)) return;
      const res = await fetch(`/api/pages/${encodeURIComponent(activePageId)}`, {
        method: 'DELETE'
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error || 'Page disconnect failed');
        return;
      }
      activePageId = null;
      await loadPages();
      renderSettings();
    };
  }

  const disconnectBtn = document.getElementById('disconnectSteadfastBtn');
  if (disconnectBtn) {
    disconnectBtn.onclick = async () => {
      await fetch(`/api/pages/${encodeURIComponent(activePageId)}/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          courier_api_key: '',
          courier_secret_key: '',
          courier_auto_book: false
        })
      });
      await loadPages();
      renderSettings();
    };
  }

  document.getElementById('savePromptBtn').onclick = async () => {
    const res = await fetch(`/api/pages/${encodeURIComponent(activePageId)}/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_prompt: document.getElementById('promptInput').value,
        inside_dhaka_charge: Math.max(0, Number(document.getElementById('insideDhakaCharge').value ?? 60)),
        outside_dhaka_charge: Math.max(0, Number(document.getElementById('outsideDhakaCharge').value ?? 120)),
        courier_auto_book: Boolean(document.getElementById('courierAutoBook').checked)
      })
    });
    const data = await res.json();
    statusEl.style.color = res.ok ? '#0f766e' : '#b91c1c';
    statusEl.textContent = res.ok ? 'Settings saved.' : (data.error || 'Failed to save settings');
    if (res.ok) await loadPages();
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

async function handleOAuthRedirect() {
  const params = new URLSearchParams(window.location.search);
  const fbError = params.get('fb_error');
  const session = params.get('connect_session');

  if (fbError) {
    alert(`Facebook connect failed: ${fbError}`);
    window.history.replaceState({}, '', '/dashboard');
    return;
  }

  if (!session) return;

  try {
    const res = await fetch(`/api/facebook/selectable-pages?session=${encodeURIComponent(session)}`);
    const data = await res.json();
    if (!res.ok || !Array.isArray(data)) {
      alert(data.error || 'Could not load Facebook pages.');
      window.history.replaceState({}, '', '/dashboard');
      return;
    }

    const modal = document.getElementById('fbConnectModal');
    const listEl = document.getElementById('fbPagesList');
    if (!modal || !listEl) return;

    listEl.innerHTML = data.length
      ? data
          .map(
            (p) => `
          <label style="display:flex;align-items:center;gap:10px;padding:8px;border:1px solid #e2e8f0;border-radius:8px;margin-bottom:8px;cursor:pointer">
            <input type="checkbox" class="fb-page-chk" value="${p.id}" checked />
            ${p.picture_url ? `<img src="${p.picture_url}" style="width:32px;height:32px;border-radius:50%;object-fit:cover" />` : ''}
            <span>${p.name || p.id}</span>
          </label>`
          )
          .join('')
      : '<p>No pages found for this account.</p>';

    modal.style.display = 'flex';

    const closeModal = () => {
      modal.style.display = 'none';
      window.history.replaceState({}, '', '/dashboard');
    };

    document.getElementById('closeFbModalBtn').onclick = closeModal;
    document.getElementById('cancelFbModalBtn').onclick = closeModal;

    document.getElementById('confirmConnectPagesBtn').onclick = async () => {
      const pageIds = Array.from(document.querySelectorAll('.fb-page-chk:checked')).map((el) => el.value);
      if (!pageIds.length) {
        alert('At least one page select করুন।');
        return;
      }

      const saveRes = await fetch('/api/facebook/connect-pages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session, page_ids: pageIds })
      });
      const saveData = await saveRes.json();
      if (!saveRes.ok) {
        alert(saveData.error || 'Page connect failed.');
        return;
      }

      if (saveData.connected?.[0]?.page_id) {
        activePageId = saveData.connected[0].page_id;
      }
      closeModal();
      await loadPages();
    };
  } catch (err) {
    console.error('handleOAuthRedirect error:', err);
  }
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

  const newOrderModal = document.getElementById('newOrderModal');
  const openNewOrderBtn = document.getElementById('openNewOrderBtn');
  const closeNewOrderBtn = document.getElementById('closeNewOrderBtn');
  const cancelNewOrderBtn = document.getElementById('cancelNewOrderBtn');
  const newOrderForm = document.getElementById('newOrderForm');

  if (openNewOrderBtn && newOrderModal) {
    openNewOrderBtn.addEventListener('click', () => {
      newOrderForm?.reset();
      newOrderModal.style.display = 'flex';
    });
  }
  const hideNewOrderModal = () => {
    if (newOrderModal) newOrderModal.style.display = 'none';
  };
  if (closeNewOrderBtn) closeNewOrderBtn.addEventListener('click', hideNewOrderModal);
  if (cancelNewOrderBtn) cancelNewOrderBtn.addEventListener('click', hideNewOrderModal);

  if (newOrderForm) {
    newOrderForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!activePageId) {
        alert('Connect/select a page first.');
        return;
      }
      const payload = {
        page_id: activePageId,
        customer_name: document.getElementById('orderCustomerName').value.trim(),
        phone: document.getElementById('orderPhone').value.trim(),
        address: document.getElementById('orderAddress').value.trim(),
        product_name: document.getElementById('orderProduct').value.trim(),
        quantity: Number(document.getElementById('orderQty').value || 1),
        amount: Number(document.getElementById('orderAmount').value || 0),
        note: document.getElementById('orderNote').value.trim(),
        status: document.getElementById('orderStatusSelect').value
      };
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || 'Failed to create order');
        return;
      }
      hideNewOrderModal();
      await loadOrders();
    });
  }

  await loadMe();
  await handleOAuthRedirect();
  await loadPages();
});
