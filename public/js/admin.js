(function () {
  const { formatCurrency, escapeHtml, api, toast, connectEvents } = App;

  let menuItems = [];
  let serverInfo = null;
  let categoryOrder = [];
  let draggingCategory = null;
  let editingId = null;

  const els = {
    restaurantName: document.getElementById('restaurant-name'),
    adminTabs: document.getElementById('admin-tabs'),
    tabMenu: document.getElementById('tab-menu'),
    tabSettings: document.getElementById('tab-settings'),
    tabQr: document.getElementById('tab-qr'),
    importForm: document.getElementById('import-form'),
    importFile: document.getElementById('import-file'),
    importMode: document.getElementById('import-mode'),
    importBtn: document.getElementById('import-btn'),
    importResult: document.getElementById('import-result'),
    formTitle: document.getElementById('form-title'),
    cancelItemEditBtn: document.getElementById('cancel-item-edit-btn'),
    menuForm: document.getElementById('menu-form'),
    itemCategory: document.getElementById('item-category'),
    categoryOptions: document.getElementById('category-options'),
    itemName: document.getElementById('item-name'),
    itemNameTa: document.getElementById('item-name-ta'),
    itemPrice: document.getElementById('item-price'),
    itemAvailable: document.getElementById('item-available'),
    saveItemBtn: document.getElementById('save-item-btn'),
    menuCount: document.getElementById('menu-count'),
    catOrderCard: document.getElementById('cat-order-card'),
    catOrderToggle: document.getElementById('cat-order-toggle'),
    catOrderArrow: document.getElementById('cat-order-arrow'),
    catOrderHint: document.getElementById('cat-order-hint'),
    catOrderBody: document.getElementById('cat-order-body'),
    catOrderCount: document.getElementById('cat-order-count'),
    catOrderList: document.getElementById('cat-order-list'),
    adminStatusFilter: document.getElementById('admin-status-filter'),
    adminCatFilter: document.getElementById('admin-cat-filter'),
    adminSearch: document.getElementById('admin-search'),
    clearMenuBtn: document.getElementById('clear-menu-btn'),
    menuTableBody: document.getElementById('menu-table-body'),
    settingName: document.getElementById('setting-name'),
    settingTables: document.getElementById('setting-tables'),
    settingPin: document.getElementById('setting-pin'),
    qrBaseUrl: document.getElementById('qr-base-url'),
    saveSettingsBtn: document.getElementById('save-settings-btn'),
    useLocalOriginBtn: document.getElementById('use-local-origin-btn'),
    useLanUrlBtn: document.getElementById('use-lan-url-btn'),
    backupStatusBadge: document.getElementById('backup-status-badge'),
    supabaseStatus: document.getElementById('supabase-status'),
    githubBackupStatus: document.getElementById('github-backup-status'),
    backupNowBtn: document.getElementById('backup-now-btn'),
    downloadBackupBtn: document.getElementById('download-backup-btn'),
    restoreBackupInput: document.getElementById('restore-backup-input'),
    restoreGithubBtn: document.getElementById('restore-github-btn'),
    lanHint: document.getElementById('lan-hint'),
    qrGrid: document.getElementById('qr-grid')
  };

  function switchTab(tab) {
    for (const btn of els.adminTabs.querySelectorAll('.tab-btn')) {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    }
    els.tabMenu.classList.toggle('hidden', tab !== 'menu');
    els.tabSettings.classList.toggle('hidden', tab !== 'settings');
    els.tabQr.classList.toggle('hidden', tab !== 'qr');
    if (tab === 'qr') renderQrCodes();
    if (tab === 'settings') loadBackupInfo();
  }

  function getOrderedCategories() {
    const present = [...new Set(menuItems.map((m) => m.category))];
    const ordered = [];
    for (const c of categoryOrder) {
      if (present.includes(c) && !ordered.includes(c)) ordered.push(c);
    }
    for (const c of present) {
      if (!ordered.includes(c)) ordered.push(c);
    }
    return ordered;
  }

  async function saveCategoryOrder(newOrder) {
    categoryOrder = newOrder;
    renderCategoryHelpers();
    renderCategoryOrderList();
    try {
      await api('/api/categories/order', {
        method: 'PUT',
        body: JSON.stringify({ order: newOrder })
      });
      toast('Category order updated live!', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function renderCategoryOrderList() {
    const ordered = getOrderedCategories();
    els.catOrderCount.textContent = `${ordered.length} ${ordered.length === 1 ? 'category' : 'categories'}`;

    if (ordered.length === 0) {
      els.catOrderList.innerHTML = `<div class="muted" style="font-size:0.84rem;padding:0.4rem 0;">Add or upload menu items to arrange their category order here.</div>`;
      return;
    }

    els.catOrderList.innerHTML = ordered
      .map((cat, idx) => {
        const count = menuItems.filter((m) => m.category === cat).length;
        const onCount = menuItems.filter((m) => m.category === cat && m.available).length;
        return `
          <div class="cat-order-row" draggable="true" data-cat="${escapeHtml(cat)}">
            <div class="cat-order-left">
              <span class="cat-order-handle" title="Drag to reorder">⋮⋮</span>
              <span class="cat-order-num">${idx + 1}</span>
              <div>
                <strong>${escapeHtml(cat)}</strong>
                <div class="muted" style="font-size:0.75rem;">${count} item(s) · ${onCount} ON</div>
              </div>
            </div>
            <div style="display:flex;gap:0.35rem;">
              <button class="btn btn-sm" type="button" data-move="up" data-cat="${escapeHtml(cat)}" ${idx === 0 ? 'disabled' : ''} title="Move Up">↑</button>
              <button class="btn btn-sm" type="button" data-move="down" data-cat="${escapeHtml(cat)}" ${idx === ordered.length - 1 ? 'disabled' : ''} title="Move Down">↓</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function renderCategoryHelpers() {
    const categories = getOrderedCategories();
    els.categoryOptions.innerHTML = categories.map((c) => `<option value="${escapeHtml(c)}"></option>`).join('');

    const current = els.adminCatFilter.value || 'All';
    els.adminCatFilter.innerHTML =
      `<option value="All">All Categories</option>` +
      categories.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    if (current === 'All' || categories.includes(current)) {
      els.adminCatFilter.value = current;
    }
  }

  function renderMenuTable() {
    const status = els.adminStatusFilter.value || 'all';
    const cat = els.adminCatFilter.value || 'All';
    const q = els.adminSearch.value.trim().toLowerCase();

    const filtered = menuItems.filter((item) => {
      if (status === 'on' && !item.available) return false;
      if (status === 'off' && item.available) return false;
      if (cat !== 'All' && item.category !== cat) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.nameTa.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
      );
    });

    els.menuCount.textContent = menuItems.length;

    if (menuItems.length === 0) {
      els.menuTableBody.innerHTML = `
        <tr>
          <td colspan="6" class="muted" style="text-align:center;padding:2rem;">
            <strong>No menu items yet.</strong><br/>
            Upload your CSV / Excel file above, or add items manually.
          </td>
        </tr>
      `;
      return;
    }

    if (filtered.length === 0) {
      els.menuTableBody.innerHTML = `<tr><td colspan="6" class="muted" style="text-align:center;padding:1.5rem;">No items match your search.</td></tr>`;
      return;
    }

    els.menuTableBody.innerHTML = filtered
      .map(
        (item) => `
          <tr style="${item.available ? '' : 'opacity:0.6;'}">
            <td><span class="badge badge-neutral">${escapeHtml(item.category)}</span></td>
            <td><strong>${escapeHtml(item.name)}</strong></td>
            <td class="tamil">${escapeHtml(item.nameTa)}</td>
            <td><strong>${formatCurrency(item.price)}</strong></td>
            <td>
              <div style="display:flex;align-items:center;gap:0.45rem;">
                <label class="switch" title="Turn item ON or OFF">
                  <input type="checkbox" data-toggle-id="${escapeHtml(item.id)}" ${item.available ? 'checked' : ''} />
                  <span class="slider"></span>
                </label>
                <span class="badge ${item.available ? 'badge-served' : 'badge-off'}">${item.available ? 'ON' : 'OFF'}</span>
              </div>
            </td>
            <td style="text-align:right;white-space:nowrap;">
              <button class="btn btn-sm" data-edit-id="${escapeHtml(item.id)}">Edit</button>
              <button class="btn btn-sm btn-danger" data-delete-id="${escapeHtml(item.id)}">Delete</button>
            </td>
          </tr>
        `
      )
      .join('');
  }

  function resetForm() {
    editingId = null;
    els.menuForm.reset();
    els.itemAvailable.checked = true;
    els.formTitle.textContent = 'Add Menu Item Manually';
    els.saveItemBtn.textContent = '+ Add Item';
    els.cancelItemEditBtn.classList.add('hidden');
  }

  function startEditItem(id) {
    const item = menuItems.find((m) => m.id === id);
    if (!item) return;
    editingId = item.id;
    els.itemCategory.value = item.category;
    els.itemName.value = item.name;
    els.itemNameTa.value = item.nameTa;
    els.itemPrice.value = item.price;
    els.itemAvailable.checked = item.available;
    els.formTitle.textContent = `Edit Item — ${item.name}`;
    els.saveItemBtn.textContent = 'Update Item';
    els.cancelItemEditBtn.classList.remove('hidden');
    els.menuForm.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function renderQrCodes() {
    const count = Math.max(1, Math.min(100, Number(els.settingTables.value) || 10));
    const baseUrl = (els.qrBaseUrl.value || window.location.origin).trim().replace(/\/+$/, '');
    const restName = (els.settingName.value || 'Mami Tiffen Stall').trim();

    let html = '';
    for (let t = 1; t <= count; t++) {
      const targetUrl = `${baseUrl}/menu.html?table=${t}`;
      const qrSrc = `/api/qr?table=${t}&baseUrl=${encodeURIComponent(baseUrl)}`;
      html += `
        <div class="qr-card">
          <div style="font-size:0.78rem;font-weight:800;color:var(--primary);text-transform:uppercase;letter-spacing:0.04em;">
            ${escapeHtml(restName)}
          </div>
          <div style="font-size:1.3rem;font-weight:900;">TABLE ${t}</div>
          <img src="${qrSrc}" alt="QR Code for Table ${t}" loading="lazy" />
          <div style="font-size:0.8rem;font-weight:700;">Scan to order</div>
          <div class="qr-url">${escapeHtml(targetUrl)}</div>
          <div style="display:flex;gap:0.35rem;flex-wrap:wrap;justify-content:center;margin-top:0.2rem;">
            <a href="/view-menu.html?table=${t}" class="btn btn-sm btn-primary" target="_blank">Menu + Ring</a>
            <a href="/menu.html?table=${t}" class="btn btn-sm" target="_blank">Self-Order</a>
          </div>
        </div>
      `;
    }
    els.qrGrid.innerHTML = html;
  }

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read selected file.'));
      reader.readAsDataURL(file);
    });
  }

  async function loadMenu() {
    menuItems = await api('/api/menu');
    renderCategoryHelpers();
    renderCategoryOrderList();
    renderMenuTable();
  }

  async function loadBackupInfo() {
    try {
      const b = await api('/api/backup/info');
      if (b.exists && b.backedUpAt) {
        const dt = new Date(b.backedUpAt);
        const timeStr = dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const kb = Math.max(1, Math.round((b.sizeBytes || 0) / 1024));
        els.backupStatusBadge.textContent = `Last: ${timeStr} (${b.menuCount} items, ${b.ordersCount} orders, ${kb} KB)`;
        els.backupStatusBadge.className = 'badge badge-served';
      } else {
        els.backupStatusBadge.textContent = 'No backup yet';
        els.backupStatusBadge.className = 'badge badge-neutral';
      }
      if (els.supabaseStatus) {
        const sp = b.supabase;
        if (sp && sp.configured) {
          if (sp.lastError) {
            els.supabaseStatus.innerHTML = `🗄️ <strong>Supabase Permanent DB</strong> — <span style="color:var(--red);">Error: ${escapeHtml(sp.lastError)}</span>`;
          } else if (sp.lastSyncedAt) {
            const t = new Date(sp.lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            els.supabaseStatus.innerHTML = `🗄️ <strong>Supabase Permanent DB CONNECTED</strong> — Auto-saved permanently (last sync <strong>${t}</strong>).`;
          } else {
            els.supabaseStatus.innerHTML = `🗄️ <strong>Supabase Permanent DB CONNECTED</strong> — Ready.`;
          }
        } else {
          els.supabaseStatus.innerHTML = `🗄️ <strong>Supabase Permanent DB not configured.</strong> Set <code>SUPABASE_URL</code> and <code>SUPABASE_KEY</code> in Render / <code>.env</code>.`;
        }
      }
      if (els.githubBackupStatus) {
        const gh = b.github;
        if (gh && gh.configured) {
          if (gh.lastError) {
            els.githubBackupStatus.innerHTML = `☁️ <strong>GitHub Cloud Backup</strong> (${escapeHtml(gh.repo)}) — <span style="color:var(--red);">Error: ${escapeHtml(gh.lastError)}</span>`;
          } else if (gh.lastPushedAt) {
            const t = new Date(gh.lastPushedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            els.githubBackupStatus.innerHTML = `☁️ <strong>GitHub Cloud Backup ON</strong> (${escapeHtml(gh.repo)} / ${escapeHtml(gh.file)}) — Last pushed at <strong>${t}</strong>. Auto-restores if Render restarts!`;
          } else {
            els.githubBackupStatus.innerHTML = `☁️ <strong>GitHub Cloud Backup ON</strong> (${escapeHtml(gh.repo)} / ${escapeHtml(gh.file)}) — Ready. Click <em>Backup Now</em> or wait for next 30-min auto-backup.`;
          }
        } else {
          els.githubBackupStatus.innerHTML = `☁️ <strong>GitHub Cloud Backup not connected yet.</strong> Add <code>GITHUB_BACKUP_TOKEN</code> and <code>GITHUB_BACKUP_REPO</code> in Render → Environment to auto-push backups every 30 mins.`;
        }
      }
    } catch {
      els.backupStatusBadge.textContent = 'Unavailable';
    }
  }

  async function loadInfo() {
    serverInfo = await api('/api/info');
    if (serverInfo.settings) {
      els.restaurantName.textContent = serverInfo.settings.restaurantName;
      els.settingName.value = serverInfo.settings.restaurantName;
      els.settingTables.value = serverInfo.settings.tableCount;
      categoryOrder = Array.isArray(serverInfo.settings.categoryOrder)
        ? serverInfo.settings.categoryOrder
        : [];
    }
    els.qrBaseUrl.value = serverInfo.defaultLanUrl || window.location.origin;
    if (serverInfo.ips && serverInfo.ips.length > 0) {
      els.lanHint.textContent = `Detected Wi-Fi IP: ${serverInfo.ips.join(', ')} — make sure customer phones are on the same Wi-Fi network.`;
    } else {
      els.lanHint.textContent = `Using ${window.location.origin}. For phone scanning, enter your PC's Wi-Fi IP address.`;
    }
  }

  // --- Events ---
  els.adminTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-tab]');
    if (!btn) return;
    switchTab(btn.dataset.tab);
  });

  els.importForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const file = els.importFile.files && els.importFile.files[0];
    if (!file) return toast('Please select a CSV or Excel file.', 'warning');

    const mode = els.importMode.value;
    if (mode === 'replace' && menuItems.length > 0) {
      if (!confirm('Replace the entire existing menu with the uploaded file?')) return;
    }

    els.importBtn.disabled = true;
    els.importBtn.textContent = 'Uploading...';
    els.importResult.classList.add('hidden');

    try {
      const dataBase64 = await readFileAsBase64(file);
      const res = await api('/api/menu/import', {
        method: 'POST',
        body: JSON.stringify({ filename: file.name, dataBase64, mode })
      });
      const parts = [
        `<strong>Upload complete!</strong>`,
        `Added: <strong>${res.imported}</strong>`,
        `Updated: <strong>${res.updated}</strong>`,
        res.skipped ? `Skipped: <strong>${res.skipped}</strong>` : '',
        `Total menu items: <strong>${res.totalMenuCount}</strong>`
      ].filter(Boolean);

      let html = `<div style="color:var(--green-dark);">${parts.join(' · ')}</div>`;
      if (res.errors && res.errors.length > 0) {
        html += `<div style="color:var(--amber);margin-top:0.3rem;">${res.errors.map(escapeHtml).join('<br/>')}</div>`;
      }
      els.importResult.innerHTML = html;
      els.importResult.classList.remove('hidden');
      els.importFile.value = '';
      toast(`Menu uploaded (${res.totalMenuCount} items total)!`, 'success');
      await loadMenu();
    } catch (err) {
      els.importResult.innerHTML = `<div style="color:var(--red);"><strong>Upload failed:</strong> ${escapeHtml(err.message)}</div>`;
      els.importResult.classList.remove('hidden');
      toast(err.message, 'error', 4500);
    } finally {
      els.importBtn.disabled = false;
      els.importBtn.textContent = '📤 Upload Menu';
    }
  });

  els.adminStatusFilter.addEventListener('change', renderMenuTable);
  els.adminCatFilter.addEventListener('change', renderMenuTable);
  els.adminSearch.addEventListener('input', renderMenuTable);
  els.cancelItemEditBtn.addEventListener('click', resetForm);

  // Category order expander toggle
  els.catOrderToggle.addEventListener('click', () => {
    const willOpen = els.catOrderBody.classList.contains('hidden');
    els.catOrderBody.classList.toggle('hidden', !willOpen);
    els.catOrderArrow.textContent = willOpen ? '▾' : '▸';
    els.catOrderHint.textContent = willOpen ? 'Tap to collapse' : 'Tap to expand';
  });

  // Category order Up / Down buttons
  els.catOrderList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-move]');
    if (!btn) return;
    const cat = btn.dataset.cat;
    const dir = btn.dataset.move;
    const list = getOrderedCategories();
    const idx = list.indexOf(cat);
    if (idx === -1) return;
    const swapIdx = dir === 'up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= list.length) return;
    [list[idx], list[swapIdx]] = [list[swapIdx], list[idx]];
    saveCategoryOrder(list);
  });

  // Category order Drag & Drop
  els.catOrderList.addEventListener('dragstart', (e) => {
    const row = e.target.closest('.cat-order-row');
    if (!row) return;
    draggingCategory = row.dataset.cat;
    row.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', draggingCategory);
  });

  els.catOrderList.addEventListener('dragend', () => {
    draggingCategory = null;
    for (const r of els.catOrderList.querySelectorAll('.cat-order-row')) {
      r.classList.remove('dragging', 'drag-over');
    }
  });

  els.catOrderList.addEventListener('dragover', (e) => {
    if (!draggingCategory) return;
    e.preventDefault();
    const row = e.target.closest('.cat-order-row');
    for (const r of els.catOrderList.querySelectorAll('.cat-order-row')) {
      r.classList.toggle('drag-over', r === row && r.dataset.cat !== draggingCategory);
    }
  });

  els.catOrderList.addEventListener('drop', (e) => {
    if (!draggingCategory) return;
    e.preventDefault();
    const targetRow = e.target.closest('.cat-order-row');
    if (!targetRow || targetRow.dataset.cat === draggingCategory) return;
    const list = getOrderedCategories();
    const fromIdx = list.indexOf(draggingCategory);
    const toIdx = list.indexOf(targetRow.dataset.cat);
    if (fromIdx === -1 || toIdx === -1) return;
    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved);
    draggingCategory = null;
    saveCategoryOrder(list);
  });

  els.clearMenuBtn.addEventListener('click', async () => {
    if (menuItems.length === 0) return;
    if (!confirm('Remove ALL menu items? You can re-upload your CSV/Excel anytime.')) return;
    try {
      await api('/api/menu', { method: 'DELETE' });
      toast('All menu items cleared.', 'warning');
      resetForm();
      await loadMenu();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  els.menuForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      category: els.itemCategory.value.trim(),
      name: els.itemName.value.trim(),
      nameTa: els.itemNameTa.value.trim(),
      price: Number(els.itemPrice.value),
      available: els.itemAvailable.checked
    };

    try {
      if (editingId) {
        await api(`/api/menu/${encodeURIComponent(editingId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload)
        });
        toast(`Updated "${payload.name}"`, 'success');
      } else {
        await api('/api/menu', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        toast(`Added "${payload.name}"`, 'success');
      }
      resetForm();
      await loadMenu();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  els.menuTableBody.addEventListener('change', async (e) => {
    const toggle = e.target.closest('input[data-toggle-id]');
    if (!toggle) return;
    const id = toggle.dataset.toggleId;
    const available = toggle.checked;
    try {
      const updated = await api(`/api/menu/${encodeURIComponent(id)}/toggle`, {
        method: 'PATCH',
        body: JSON.stringify({ available })
      });
      toast(`${updated.name} turned ${updated.available ? 'ON' : 'OFF'}`, updated.available ? 'success' : 'warning');
      await loadMenu();
    } catch (err) {
      toast(err.message, 'error');
      toggle.checked = !available;
    }
  });

  els.menuTableBody.addEventListener('click', async (e) => {
    const editBtn = e.target.closest('button[data-edit-id]');
    if (editBtn) return startEditItem(editBtn.dataset.editId);

    const delBtn = e.target.closest('button[data-delete-id]');
    if (delBtn) {
      const id = delBtn.dataset.deleteId;
      const item = menuItems.find((m) => m.id === id);
      if (!item || !confirm(`Delete "${item.name}"?`)) return;
      try {
        await api(`/api/menu/${encodeURIComponent(id)}`, { method: 'DELETE' });
        toast(`Deleted "${item.name}"`, 'warning');
        if (editingId === id) resetForm();
        await loadMenu();
      } catch (err) {
        toast(err.message, 'error');
      }
    }
  });

  els.saveSettingsBtn.addEventListener('click', async () => {
    try {
      const body = {
        restaurantName: els.settingName.value.trim(),
        tableCount: Number(els.settingTables.value)
      };
      const pinVal = els.settingPin.value.trim();
      if (pinVal !== '') {
        body.counterPin = pinVal;
      }
      const updated = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(body)
      });
      if (pinVal !== '') {
        App.setStoredPin(pinVal);
        els.settingPin.value = '';
      }
      els.restaurantName.textContent = updated.restaurantName;
      renderQrCodes();
      toast('Settings saved & QR codes updated!', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  els.backupNowBtn.addEventListener('click', async () => {
    els.backupNowBtn.disabled = true;
    try {
      const res = await api('/api/backup/run', { method: 'POST' });
      await loadBackupInfo();
      if (res.githubResult && res.githubResult.ok) {
        toast('Saved locally & pushed to private GitHub backup!', 'success', 4000);
      } else if (res.githubResult && res.githubResult.error) {
        toast(`Local backup saved, GitHub push failed: ${res.githubResult.error}`, 'warning', 5000);
      } else {
        toast('Full local backup saved (old backup replaced)!', 'success');
      }
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      els.backupNowBtn.disabled = false;
    }
  });

  els.downloadBackupBtn.addEventListener('click', async () => {
    try {
      const headers = {};
      const pin = App.getStoredPin();
      if (pin) headers['X-Counter-Pin'] = pin;
      const res = await fetch('/api/backup/download', { headers });
      if (!res.ok) throw new Error('Failed to download backup');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `mami-tiffen-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast('Full backup downloaded!', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  els.restoreBackupInput.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (!confirm('Restore ALL data from this backup? Current menu and orders will be replaced.')) {
      e.target.value = '';
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await api('/api/backup/restore', {
        method: 'POST',
        body: JSON.stringify({ backup: parsed })
      });
      toast(`Restored ${res.menuCount} menu items & ${res.ordersCount} orders!`, 'success', 4500);
      await Promise.all([loadInfo(), loadMenu(), loadBackupInfo()]);
    } catch (err) {
      toast(err.message || 'Invalid backup file.', 'error', 4500);
    } finally {
      e.target.value = '';
    }
  });

  els.restoreGithubBtn.addEventListener('click', async () => {
    if (!confirm('Restore ALL data from your GitHub backup (backup-latest.json)? Current menu and orders will be replaced.')) {
      return;
    }
    els.restoreGithubBtn.disabled = true;
    try {
      const res = await api('/api/backup/restore-github', { method: 'POST' });
      const timeNote = res.backedUpAt ? ` (from ${new Date(res.backedUpAt).toLocaleString()})` : '';
      toast(`Restored from GitHub: ${res.menuCount} items, ${res.ordersCount} orders${timeNote}!`, 'success', 4500);
      await Promise.all([loadInfo(), loadMenu(), loadBackupInfo()]);
    } catch (err) {
      toast(err.message, 'error', 4500);
    } finally {
      els.restoreGithubBtn.disabled = false;
    }
  });

  els.useLocalOriginBtn.addEventListener('click', () => {
    els.qrBaseUrl.value = window.location.origin;
    renderQrCodes();
  });

  els.useLanUrlBtn.addEventListener('click', () => {
    if (serverInfo && serverInfo.defaultLanUrl) {
      els.qrBaseUrl.value = serverInfo.defaultLanUrl;
      renderQrCodes();
    }
  });

  // Init (PIN-gated)
  App.ensurePinGate('Admin Menu & Backup').then(() => {
    Promise.all([loadInfo(), loadMenu(), loadBackupInfo()])
      .then(() => {
        if (window.location.hash === '#qr') switchTab('qr');
        else if (window.location.hash === '#settings') switchTab('settings');
      })
      .catch((err) => toast(err.message, 'error'));
  });

  connectEvents({
    menu_updated: () => loadMenu(),
    settings_updated: (s) => {
      if (s && s.restaurantName) els.restaurantName.textContent = s.restaurantName;
      if (s && Array.isArray(s.categoryOrder)) {
        categoryOrder = s.categoryOrder;
        renderCategoryHelpers();
        renderCategoryOrderList();
      }
    }
  });
})();
