let pages = [];
let activePageId = null;
let threads = [];
let activeSenderId = null;

function setAvatar(imgEl, fallbackEl, url, label) {
  const initial = (label || 'F').trim().charAt(0).toUpperCase() || 'F';
  fallbackEl.textContent = initial;
  if (url) {
    imgEl.src = url;
    imgEl.style.display = 'inline-block';
    fallbackEl.style.display = 'none';
    imgEl.onerror = () => {
      imgEl.style.display = 'none';
      fallbackEl.style.display = 'inline-flex';
    };
  } else {
    imgEl.style.display = 'none';
    fallbackEl.style.display = 'inline-flex';
  }
}

function renderActivePageLogo() {
  const page = pages.find((p) => String(p.page_id) === String(activePageId));
  const logoEl = document.getElementById('activePageLogo');
  if (!logoEl) return;
  if (page?.page_picture_url) {
    logoEl.src = page.page_picture_url;
    logoEl.style.display = 'inline-block';
  } else {
    logoEl.src = '';
    logoEl.style.display = 'none';
  }
  if (page?.credits_balance !== undefined) {
    document.getElementById('creditBalance').textContent = Number(page.credits_balance).toFixed(1);
  }
}

function renderThreads() {
  const q = (document.getElementById('threadSearch')?.value || '').toLowerCase();
  const listEl = document.getElementById('conversationList');
  const filtered = threads.filter((t) =>
    String(t.sender_name || '').toLowerCase().includes(q) ||
    String(t.sender_id || '').toLowerCase().includes(q)
  );

  document.getElementById('threadCount').textContent = String(filtered.length);
  listEl.innerHTML = '';

  filtered.forEach((t) => {
    const displayName = t.sender_name || `ID: ${t.sender_id}`;
    const item = document.createElement('div');
    item.className = `thread-item ${String(t.sender_id) === String(activeSenderId) ? 'active' : ''}`;
    item.innerHTML = `
      <img class="avatar t-img" src="${t.sender_avatar_url || ''}" style="${t.sender_avatar_url ? '' : 'display:none'}" />
      <div class="avatar-fallback t-fb" style="${t.sender_avatar_url ? 'display:none' : ''}">${displayName.charAt(0).toUpperCase()}</div>
      <div style="min-width:0;flex:1">
        <div class="customer-name">${displayName}</div>
        <div class="customer-sub">ID: ${t.sender_id}</div>
        <div class="customer-sub" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${t.incoming_text || ''}</div>
      </div>
    `;
    const img = item.querySelector('.t-img');
    const fb = item.querySelector('.t-fb');
    img.onerror = () => { img.style.display = 'none'; fb.style.display = 'inline-flex'; };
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
