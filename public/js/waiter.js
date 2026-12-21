(function () {
  const { formatCurrency, formatTime, escapeHtml, api, toast, connectEvents } = App;

  const WAITER_NAME_KEY = 'mami_waiter_name_v1';
  const AUTO_KOT_KEY = 'mami_waiter_autokot_v1';

  let waiterName = '';
  let autoKotDefault = false;
  try {
    waiterName = localStorage.getItem(WAITER_NAME_KEY) || '';
    autoKotDefault = localStorage.getItem(AUTO_KOT_KEY) === 'true';
  } catch {}

  let tableCount = 10;
  let menuItems = [];
  let categoryOrder = [];
  let orders = [];
  let billRequests = {};

  let activeTab = 'tables'; // tables | order | needed | bills
  let neededSubtab = 'items'; // items | kots
  let selectedTable = 1;
  let selectedCategory = 'All';
  let searchQuery = '';
  let cart = new Map(); // itemId -> qty
  let editingOrderId = null;

  const els = {
    restaurantName: document.getElementById('restaurant-name'),
    liveDot: document.getElementById('live-dot'),
    waiterNameBtn: document.getElementById('waiter-name-btn'),
    waiterNameLabel: document.getElementById('waiter-name-label'),
    viewTables: document.getElementById('view-tables'),
    viewOrder: document.getElementById('view-order'),
    viewNeeded: document.getElementById('view-needed'),
    viewBills: document.getElementById('view-bills'),
    refreshTablesBtn: document.getElementById('refresh-tables-btn'),
    waiterTableGrid: document.getElementById('waiter-table-grid'),
    orderTableLabel: document.getElementById('order-table-label'),
    openTableDetailBtn: document.getElementById('open-table-detail-btn'),
    waiterTableStrip: document.getElementById('waiter-table-strip'),
    editingBanner: document.getElementById('editing-banner'),
    editingOrderCode: document.getElementById('editing-order-code'),
    cancelEditBtn: document.getElementById('cancel-edit-btn'),
    menuSearch: document.getElementById('menu-search'),
    categoryTabs: document.getElementById('category-tabs'),
    tabsPrevBtn: document.getElementById('tabs-prev-btn'),
    tabsNextBtn: document.getElementById('tabs-next-btn'),
    menuContainer: document.getElementById('menu-container'),
    subtabItemsBtn: document.getElementById('subtab-items-btn'),
    subtabKotsBtn: document.getElementById('subtab-kots-btn'),
    neededItemsPanel: document.getElementById('needed-items-panel'),
    neededKotsPanel: document.getElementById('needed-kots-panel'),
    waiterClearedTotal: document.getElementById('waiter-cleared-total'),
    waiterBillsList: document.getElementById('waiter-bills-list'),
    cartBar: document.getElementById('waiter-cart-bar'),
    openCartBtn: document.getElementById('open-cart-btn'),
    cartCount: document.getElementById('cart-count'),
    cartTotal: document.getElementById('cart-total'),
    cartBarSub: document.getElementById('cart-bar-sub'),
    cartCtaLabel: document.getElementById('cart-cta-label'),
    badgeTables: document.getElementById('badge-tables'),
    badgeNeeded: document.getElementById('badge-needed'),
    badgeBills: document.getElementById('badge-bills'),
    tableModal: document.getElementById('table-modal'),
    tableModalTitle: document.getElementById('table-modal-title'),
    tableModalSub: document.getElementById('table-modal-sub'),
    tableModalBody: document.getElementById('table-modal-body'),
    closeTableModalBtn: document.getElementById('close-table-modal-btn'),
    tableModalAddBtn: document.getElementById('table-modal-add-btn'),
    cartModal: document.getElementById('cart-modal'),
    cartModalTitle: document.getElementById('cart-modal-title'),
    cartModalSub: document.getElementById('cart-modal-sub'),
    closeCartBtn: document.getElementById('close-cart-btn'),
    cartItemsList: document.getElementById('cart-items-list'),
    orderNote: document.getElementById('order-note'),
    autoKotWrap: document.getElementById('auto-kot-wrap'),
    autoKotChk: document.getElementById('auto-kot-chk'),
    modalTotal: document.getElementById('modal-total'),
    clearCartBtn: document.getElementById('clear-cart-btn'),
    submitOrderBtn: document.getElementById('submit-order-btn')
  };

  function vibrate(ms = 25) {
    if (navigator.vibrate) navigator.vibrate(ms);
  }

  function updateWaiterNameUi() {
    els.waiterNameLabel.textContent = waiterName || 'Set Name';
    els.autoKotChk.checked = autoKotDefault;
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

  function getActiveOrdersForTable(t) {
    return orders
      .filter((o) => o.table === t && ['pending', 'accepted', 'served'].includes(o.status))
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  }

  function getTableState(t) {
    const active = getActiveOrdersForTable(t);
    const billReq = billRequests[String(t)] || null;
    const pendingCount = active.filter((o) => o.status === 'pending').length;
    const kitchenCount = active.filter((o) => o.status === 'accepted').length;
    const servedCount = active.filter((o) => o.status === 'served').length;
    const grandTotal = active.reduce((s, o) => s + (Number(o.total) || 0), 0);
    const confirmedTotal = active
      .filter((o) => o.status === 'accepted' || o.status === 'served')
      .reduce((s, o) => s + (Number(o.total) || 0), 0);

    let state = 'free';
    let label = 'Free';
    if (billReq) { state = 'bill'; label = 'BILL REQ'; }
    else if (pendingCount > 0) { state = 'pending'; label = `${pendingCount} Pending`; }
    else if (kitchenCount > 0) { state = 'kitchen'; label = 'Preparing'; }
    else if (servedCount > 0) { state = 'served'; label = 'Served'; }

    return { table: t, active, billReq, pendingCount, kitchenCount, servedCount, grandTotal, confirmedTotal, state, label };
  }

  function switchTab(tab) {
    activeTab = tab;
    for (const btn of document.querySelectorAll('.waiter-nav-btn')) {
      btn.classList.toggle('active', btn.dataset.wtab === tab);
    }
    els.viewTables.classList.toggle('hidden', tab !== 'tables');
    els.viewOrder.classList.toggle('hidden', tab !== 'order');
    els.viewNeeded.classList.toggle('hidden', tab !== 'needed');
    els.viewBills.classList.toggle('hidden', tab !== 'bills');
    renderCartBar();
    if (tab === 'order') requestAnimationFrame(updateTabArrows);
  }

  function updateBadges() {
    const pendingCount = orders.filter((o) => o.status === 'pending').length;
    const kitchenCount = orders.filter((o) => o.status === 'accepted').length;
    const neededCount = pendingCount + kitchenCount;
    const billCount = Object.keys(billRequests).length;

    els.badgeTables.textContent = pendingCount;
    els.badgeTables.classList.toggle('hidden', pendingCount === 0);

    els.badgeNeeded.textContent = neededCount;
    els.badgeNeeded.classList.toggle('hidden', neededCount === 0);

    els.badgeBills.textContent = billCount;
    els.badgeBills.classList.toggle('hidden', billCount === 0);
  }

  function renderTablesGrid() {
    let html = '';
    for (let t = 1; t <= tableCount; t++) {
      const info = getTableState(t);
      html += `
        <button type="button" class="waiter-table-tile state-${info.state}" data-table-tile="${t}">
          <div class="waiter-table-num">T${t}</div>
          <div class="waiter-table-state">${escapeHtml(info.label)}</div>
          ${info.grandTotal > 0 ? `<div class="waiter-table-total">${formatCurrency(info.grandTotal)}</div>` : `<div class="waiter-table-total muted" style="font-weight:600;">—</div>`}
        </button>
      `;
    }
    els.waiterTableGrid.innerHTML = html;
  }

  function renderTableStrip() {
    els.orderTableLabel.textContent = `Table ${selectedTable}`;
    let html = '';
    for (let t = 1; t <= tableCount; t++) {
      const info = getTableState(t);
      const cls = [
        'table-chip',
        t === selectedTable ? 'active' : '',
        info.billReq ? 'has-bill' : info.active.length > 0 ? 'has-active' : ''
      ].join(' ');
      html += `<button type="button" class="${cls}" data-select-table="${t}">T${t}</button>`;
    }
    els.waiterTableStrip.innerHTML = html;
  }

  function getMenuItemById(id) {
    return menuItems.find((m) => m.id === id);
  }

  function getEditingOrder() {
    if (!editingOrderId) return null;
    return orders.find((o) => o.id === editingOrderId) || null;
  }

  function getCartSummary() {
    let count = 0;
    let total = 0;
    const items = [];
    const editingOrder = getEditingOrder();

    for (const [itemId, qty] of cart.entries()) {
      if (qty <= 0) continue;
      const menu = getMenuItemById(itemId);
      const fallback = editingOrder ? editingOrder.items.find((i) => i.itemId === itemId) : null;
      const info = menu || fallback;
      if (!info) continue;
      const lineTotal = info.price * qty;
      count += qty;
      total += lineTotal;
      items.push({ itemId, name: info.name, nameTa: info.nameTa, price: info.price, qty, lineTotal });
    }
    return { count, total, items };
  }

  function updateTabArrows() {
    const el = els.categoryTabs;
    const overflowing = el.scrollWidth > el.clientWidth + 2;
    els.tabsPrevBtn.classList.toggle('hidden', !overflowing);
    els.tabsNextBtn.classList.toggle('hidden', !overflowing);
    if (overflowing) {
      els.tabsPrevBtn.disabled = el.scrollLeft <= 1;
      els.tabsNextBtn.disabled = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2;
    }
  }

  function renderCategoryTabs() {
    const ordered = getOrderedCategories();
    const categories = ['All', ...ordered];
    if (!categories.includes(selectedCategory)) selectedCategory = 'All';
    if (menuItems.length === 0) {
      els.categoryTabs.innerHTML = '';
      updateTabArrows();
      return;
    }
    els.categoryTabs.innerHTML = categories
      .map((c) => `<button class="tab-btn ${c === selectedCategory ? 'active' : ''}" data-cat="${escapeHtml(c)}">${escapeHtml(c)}</button>`)
      .join('');
    requestAnimationFrame(updateTabArrows);
  }

  function renderMenu() {
    if (menuItems.length === 0) {
      els.menuContainer.innerHTML = `<div class="empty-state" style="margin-top:0.75rem;"><strong>No menu items yet.</strong><br/>Upload the menu in the Admin page first.</div>`;
      return;
    }
    const q = searchQuery.trim().toLowerCase();
    const filtered = menuItems.filter((item) => {
      if (selectedCategory !== 'All' && item.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.nameTa.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
      );
    });
    if (filtered.length === 0) {
      els.menuContainer.innerHTML = `<div class="empty-state" style="margin-top:0.75rem;">No items match "${escapeHtml(searchQuery)}".</div>`;
      return;
    }

    const grouped = new Map();
    for (const item of filtered) {
      if (!grouped.has(item.category)) grouped.set(item.category, []);
      grouped.get(item.category).push(item);
    }

    let html = '';
    for (const category of getOrderedCategories().filter((c) => grouped.has(c))) {
      const items = grouped.get(category);
      html += `
        <div class="category-heading">
          <span>${escapeHtml(category)}</span>
          <span class="category-count">${items.length}</span>
        </div>
        <div class="swiggy-list">
      `;
      for (const item of items) {
        const qty = cart.get(item.id) || 0;
        const isOff = !item.available;
        html += `
          <div class="swiggy-item ${isOff ? 'unavailable' : ''}">
            <div class="swiggy-item-left">
              <div class="swiggy-name"><span class="veg-dot"></span>${escapeHtml(item.name)}</div>
              <div class="swiggy-tamil tamil">${escapeHtml(item.nameTa)}</div>
              <div class="swiggy-price">
                ${formatCurrency(item.price)}
                ${isOff ? `<span class="badge badge-off" style="margin-left:0.35rem;">OFF</span>` : ''}
              </div>
            </div>
            ${
              qty > 0
                ? `<div class="stepper">
                     <button data-action="dec" data-id="${escapeHtml(item.id)}">−</button>
                     <span>${qty}</span>
                     <button data-action="inc" data-id="${escapeHtml(item.id)}" ${isOff ? 'disabled' : ''}>+</button>
                   </div>`
                : `<button class="add-btn" data-action="add" data-id="${escapeHtml(item.id)}" ${isOff ? 'disabled' : ''}>${isOff ? 'OFF' : 'ADD'}</button>`
            }
          </div>
        `;
      }
      html += `</div>`;
    }
    els.menuContainer.innerHTML = html;
  }

  function renderCartBar() {
    const { count, total } = getCartSummary();
    const editingOrder = getEditingOrder();

    if (editingOrder) {
      els.editingBanner.classList.remove('hidden');
      els.editingOrderCode.textContent = editingOrder.orderCode;
      els.openCartBtn.classList.add('editing');
      els.cartBarSub.textContent = `Editing ${editingOrder.orderCode} (Table ${editingOrder.table})`;
      els.cartCtaLabel.textContent = 'SAVE';
      els.cartModalTitle.textContent = `Edit ${editingOrder.orderCode}`;
      els.submitOrderBtn.textContent = 'Save Changes';
      els.autoKotWrap.classList.add('hidden');
    } else {
      els.editingBanner.classList.add('hidden');
      els.openCartBtn.classList.remove('editing');
      els.cartBarSub.textContent = `Table ${selectedTable} · tap to send order`;
      els.cartCtaLabel.textContent = 'REVIEW';
      els.cartModalTitle.textContent = `New Order — Table ${selectedTable}`;
      els.submitOrderBtn.textContent = els.autoKotChk.checked ? 'Send Direct KOT' : 'Send Order to Counter';
      els.autoKotWrap.classList.remove('hidden');
    }
    els.cartModalSub.textContent = `Table ${selectedTable}${waiterName ? ` · Waiter: ${waiterName}` : ''}`;

    const show = activeTab === 'order' && count > 0;
    els.cartBar.classList.toggle('hidden', !show);
    if (count > 0) {
      els.cartCount.textContent = count;
      els.cartTotal.textContent = formatCurrency(total);
    }
  }

  function renderCartModal() {
    const { items, total } = getCartSummary();
    if (items.length === 0) {
      els.cartItemsList.innerHTML = `<div class="empty-state" style="padding:1rem;">Cart is empty.</div>`;
    } else {
      els.cartItemsList.innerHTML = items
        .map(
          (i) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:0.55rem;padding:0.5rem 0;border-bottom:1px dashed var(--border);">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:800;font-size:0.9rem;">${escapeHtml(i.name)}</div>
                <div class="tamil" style="font-size:0.78rem;">${escapeHtml(i.nameTa)}</div>
              </div>
              <div class="stepper" style="min-width:80px;height:30px;">
                <button style="height:30px;" data-modal-action="dec" data-id="${escapeHtml(i.itemId)}">−</button>
                <span style="font-size:0.84rem;">${i.qty}</span>
                <button style="height:30px;" data-modal-action="inc" data-id="${escapeHtml(i.itemId)}">+</button>
              </div>
              <div style="font-weight:800;min-width:52px;text-align:right;font-size:0.88rem;">${formatCurrency(i.lineTotal)}</div>
            </div>
          `
        )
        .join('');
    }
    els.modalTotal.textContent = formatCurrency(total);
    els.submitOrderBtn.disabled = items.length === 0;
  }

  function renderNeeded() {
    // 1. Aggregated dishes needed (pending + accepted)
    const dishMap = new Map();
    for (const o of orders) {
      if (o.status !== 'pending' && o.status !== 'accepted') continue;
      for (const it of o.items) {
        if (!dishMap.has(it.itemId)) {
          dishMap.set(it.itemId, { name: it.name, nameTa: it.nameTa, pending: 0, preparing: 0, tables: new Set() });
        }
        const entry = dishMap.get(it.itemId);
        if (o.status === 'pending') entry.pending += it.qty;
        else entry.preparing += it.qty;
        entry.tables.add(`T${o.table}`);
      }
    }
    const dishes = [...dishMap.values()].sort((a, b) => (b.pending + b.preparing) - (a.pending + a.preparing));

    if (dishes.length === 0) {
      els.neededItemsPanel.innerHTML = `<div class="empty-state">All clear! No pending or preparing items right now.</div>`;
    } else {
      els.neededItemsPanel.innerHTML = `
        <div class="swiggy-list">
          ${dishes
            .map((d) => {
              const total = d.pending + d.preparing;
              return `
                <div class="needed-row">
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:800;font-size:0.95rem;">${escapeHtml(d.name)}</div>
                    <div class="tamil" style="font-size:0.82rem;">${escapeHtml(d.nameTa)}</div>
                    <div style="display:flex;gap:0.35rem;flex-wrap:wrap;margin-top:0.28rem;">
                      ${d.pending > 0 ? `<span class="badge badge-pending">${d.pending} Pending</span>` : ''}
                      ${d.preparing > 0 ? `<span class="badge badge-accepted">${d.preparing} Kitchen</span>` : ''}
                      <span class="badge badge-neutral">${escapeHtml([...d.tables].join(', '))}</span>
                    </div>
                  </div>
                  <div class="needed-qty-pill">×${total}</div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    }

    // 2. KOT list (pending & preparing)
    const activeKots = orders
      .filter((o) => o.status === 'pending' || o.status === 'accepted')
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === 'pending' ? -1 : 1;
        return new Date(a.createdAt) - new Date(b.createdAt);
      });

    if (activeKots.length === 0) {
      els.neededKotsPanel.innerHTML = `<div class="empty-state">No open KOTs to serve right now.</div>`;
    } else {
      els.neededKotsPanel.innerHTML = activeKots
        .map((o) => {
          const isPending = o.status === 'pending';
          return `
            <div class="kot-round ${o.status}" style="margin-bottom:0.6rem;">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:0.4rem;flex-wrap:wrap;">
                <div>
                  <span class="badge badge-table">T${o.table}</span>
                  <strong style="margin-left:0.3rem;">${o.kotNumber ? escapeHtml(o.kotNumber) : escapeHtml(o.orderCode)}</strong>
                  ${o.waiterName ? `<span class="source-tag">${escapeHtml(o.waiterName)}</span>` : ''}
                  <span class="muted" style="font-size:0.74rem;"> · ${formatTime(o.createdAt)}</span>
                </div>
                <span class="badge ${isPending ? 'badge-pending' : 'badge-accepted'}">${isPending ? 'Pending' : 'Preparing'}</span>
              </div>
              <div style="margin-top:0.35rem;font-size:0.86rem;">
                ${o.items.map((i) => `<div><strong>${i.qty}×</strong> ${escapeHtml(i.name)} <span class="tamil">(${escapeHtml(i.nameTa)})</span></div>`).join('')}
              </div>
              ${o.note ? `<div style="font-size:0.78rem;font-style:italic;margin-top:0.2rem;">Note: ${escapeHtml(o.note)}</div>` : ''}
              <div style="display:flex;gap:0.4rem;margin-top:0.5rem;">
                ${
                  isPending
                    ? `<button class="btn btn-primary btn-sm" style="flex:1;" data-kot-action="accept" data-id="${escapeHtml(o.id)}">✓ Accept KOT</button>
                       <button class="btn btn-sm" data-kot-action="edit" data-id="${escapeHtml(o.id)}">Edit</button>
                       <button class="btn btn-danger btn-sm" data-kot-action="cancel" data-id="${escapeHtml(o.id)}">Cancel</button>`
                    : `<button class="btn btn-success btn-sm btn-block" data-kot-action="serve" data-id="${escapeHtml(o.id)}">✓ Mark as Served</button>`
                }
              </div>
            </div>
          `;
        })
        .join('');
    }
  }

  function renderBills() {
    const clearedTotal = orders
      .filter((o) => o.status === 'billed')
      .reduce((s, o) => s + (Number(o.total) || 0), 0);
    els.waiterClearedTotal.textContent = formatCurrency(clearedTotal);

    const activeTables = [];
    for (let t = 1; t <= tableCount; t++) {
      const st = getTableState(t);
      if (st.active.length > 0) activeTables.push(st);
    }
    activeTables.sort((a, b) => (b.billReq ? 1 : 0) - (a.billReq ? 1 : 0) || a.table - b.table);

    if (activeTables.length === 0) {
      els.waiterBillsList.innerHTML = `<div class="empty-state">No unbilled tables right now.</div>`;
      return;
    }

    els.waiterBillsList.innerHTML = activeTables
      .map((st) => {
        const itemMap = new Map();
        for (const o of st.active) {
          for (const it of o.items) {
            const prev = itemMap.get(it.itemId) || { name: it.name, qty: 0, lineTotal: 0 };
            prev.qty += it.qty;
            prev.lineTotal += it.lineTotal;
            itemMap.set(it.itemId, prev);
          }
        }
        const combined = [...itemMap.values()];
        const canBill = st.confirmedTotal > 0;
        const canClear = st.confirmedTotal > 0 && st.pendingCount === 0;

        return `
          <div class="table-group-card state-${st.state}">
            <div class="table-group-head">
              <div>
                <div class="table-title-big">Table ${st.table}</div>
                <div class="muted" style="font-size:0.78rem;">${st.active.length} round(s) · ${st.pendingCount > 0 ? `${st.pendingCount} pending` : 'Confirmed'}</div>
              </div>
              <div style="text-align:right;">
                <span class="badge ${st.billReq ? 'badge-bill' : st.pendingCount > 0 ? 'badge-pending' : st.kitchenCount > 0 ? 'badge-accepted' : 'badge-served'}">${escapeHtml(st.label)}</span>
                <div style="font-weight:900;font-size:1.05rem;margin-top:0.2rem;">${formatCurrency(st.grandTotal)}</div>
              </div>
            </div>
            <div style="font-size:0.84rem;">
              ${combined.map((ci) => `<div style="display:flex;justify-content:space-between;padding:0.12rem 0;"><span><strong>${ci.qty}×</strong> ${escapeHtml(ci.name)}</span><span>${formatCurrency(ci.lineTotal)}</span></div>`).join('')}
            </div>
            <div style="display:flex;gap:0.45rem;flex-wrap:wrap;">
              ${
                canBill && !st.billReq
                  ? `<button class="btn btn-purple btn-sm" style="flex:1;" data-bill-action="request" data-table="${st.table}">🧾 Request Bill</button>`
                  : ''
              }
              ${
                canClear
                  ? `<button class="btn btn-success btn-sm" style="flex:1;" data-bill-action="clear" data-table="${st.table}">✅ Billed &amp; Clear</button>`
                  : ''
              }
              <button class="btn btn-sm" data-bill-action="add" data-table="${st.table}">+ Add Item</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function openTableModal(t) {
    selectedTable = t;
    const st = getTableState(t);
    els.tableModalTitle.textContent = `Table ${t}`;
    els.tableModalSub.textContent = st.active.length
      ? `${st.active.length} active order(s) · Total ${formatCurrency(st.grandTotal)}`
      : 'Table is currently free';

    if (st.active.length === 0) {
      els.tableModalBody.innerHTML = `<div class="empty-state" style="padding:1.25rem;">No active orders on Table ${t}. Tap below to take an order.</div>`;
    } else {
      const rounds = st.active
        .map((o) => {
          const isPending = o.status === 'pending';
          const isKitchen = o.status === 'accepted';
          return `
            <div class="kot-round ${o.status}" style="margin-bottom:0.55rem;">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:0.4rem;">
                <div>
                  <strong>${o.kotNumber ? escapeHtml(o.kotNumber) : escapeHtml(o.orderCode)}</strong>
                  ${o.waiterName ? `<span class="source-tag">${escapeHtml(o.waiterName)}</span>` : ''}
                  <span class="muted" style="font-size:0.74rem;"> · ${formatTime(o.createdAt)}</span>
                </div>
                <span class="badge ${isPending ? 'badge-pending' : isKitchen ? 'badge-accepted' : 'badge-served'}">
                  ${isPending ? 'Pending' : isKitchen ? 'Preparing' : '✓ Served'}
                </span>
              </div>
              <div style="margin-top:0.3rem;font-size:0.84rem;">
                ${o.items.map((i) => `<div style="display:flex;justify-content:space-between;"><span><strong>${i.qty}×</strong> ${escapeHtml(i.name)}</span><span>${formatCurrency(i.lineTotal)}</span></div>`).join('')}
              </div>
              ${o.note ? `<div style="font-size:0.76rem;font-style:italic;margin-top:0.2rem;">Note: ${escapeHtml(o.note)}</div>` : ''}
              <div style="display:flex;gap:0.4rem;margin-top:0.45rem;">
                ${
                  isPending
                    ? `<button class="btn btn-primary btn-sm" style="flex:1;" data-tm-action="accept" data-id="${escapeHtml(o.id)}">✓ Accept KOT</button>
                       <button class="btn btn-sm" data-tm-action="edit" data-id="${escapeHtml(o.id)}">Edit</button>
                       <button class="btn btn-danger btn-sm" data-tm-action="cancel" data-id="${escapeHtml(o.id)}">Cancel</button>`
                    : isKitchen
                    ? `<button class="btn btn-success btn-sm btn-block" data-tm-action="serve" data-id="${escapeHtml(o.id)}">✓ Mark as Served</button>`
                    : ''
                }
              </div>
            </div>
          `;
        })
        .join('');

      const footerActions = [];
      if (st.confirmedTotal > 0 && !st.billReq) {
        footerActions.push(`<button class="btn btn-purple btn-sm" style="flex:1;" data-tm-action="request-bill" data-table="${t}">🧾 Request Bill</button>`);
      }
      if (st.confirmedTotal > 0 && st.pendingCount === 0) {
        footerActions.push(`<button class="btn btn-success btn-sm" style="flex:1;" data-tm-action="clear-table" data-table="${t}">✅ Billed &amp; Clear</button>`);
      }

      els.tableModalBody.innerHTML =
        rounds +
        (footerActions.length > 0 ? `<div style="display:flex;gap:0.45rem;margin-top:0.5rem;">${footerActions.join('')}</div>` : '');
    }

    els.tableModal.classList.remove('hidden');
  }

  function renderAll() {
    updateBadges();
    renderTablesGrid();
    renderTableStrip();
    renderCategoryTabs();
    renderMenu();
    renderCartBar();
    renderNeeded();
    renderBills();
  }

  function updateQty(itemId, delta) {
    const next = (cart.get(itemId) || 0) + delta;
    if (delta > 0) {
      const m = getMenuItemById(itemId);
      if (m && !m.available) return toast(`${m.name} is turned OFF.`, 'warning');
    }
    if (next <= 0) cart.delete(itemId);
    else if (next <= 99) cart.set(itemId, next);
    vibrate(15);
    renderMenu();
    renderCartBar();
    if (!els.cartModal.classList.contains('hidden')) renderCartModal();
  }

  function startEditingOrder(orderId) {
    const o = orders.find((x) => x.id === orderId);
    if (!o || o.status !== 'pending') return toast('Order already locked.', 'warning');
    editingOrderId = o.id;
    selectedTable = o.table;
    cart = new Map();
    for (const it of o.items) cart.set(it.itemId, it.qty);
    els.orderNote.value = o.note || '';
    els.tableModal.classList.add('hidden');
    switchTab('order');
    renderTableStrip();
    renderMenu();
    renderCartBar();
  }

  function stopEditingOrder() {
    editingOrderId = null;
    cart.clear();
    els.orderNote.value = '';
    els.cartModal.classList.add('hidden');
    renderMenu();
    renderCartBar();
  }

  async function submitOrder() {
    const { items } = getCartSummary();
    if (items.length === 0) return;

    const payload = {
      table: selectedTable,
      source: 'waiter',
      waiterName: waiterName || 'Waiter',
      autoAccept: !editingOrderId && els.autoKotChk.checked,
      items: items.map((i) => ({ itemId: i.itemId, qty: i.qty })),
      note: els.orderNote.value.trim()
    };

    els.submitOrderBtn.disabled = true;
    try {
      if (editingOrderId) {
        const updated = await api(`/api/orders/${encodeURIComponent(editingOrderId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload)
        });
        toast(`${updated.orderCode} updated!`, 'success');
        stopEditingOrder();
      } else {
        const created = await api('/api/orders', {
          method: 'POST',
          body: JSON.stringify(payload)
        });
        toast(
          created.kotNumber
            ? `${created.kotNumber} sent straight to kitchen (Table ${created.table})!`
            : `${created.orderCode} sent to counter (Table ${created.table})!`,
          'success'
        );
        cart.clear();
        els.orderNote.value = '';
        els.cartModal.classList.add('hidden');
      }
      vibrate(40);
      await loadOrdersAndBills();
    } catch (err) {
      toast(err.message, 'error', 4200);
      if (err.status === 409) {
        stopEditingOrder();
        await loadOrdersAndBills();
      }
    } finally {
      els.submitOrderBtn.disabled = false;
    }
  }

  async function performOrderAction(action, id, table) {
    try {
      if (action === 'accept') {
        const r = await api(`/api/orders/${encodeURIComponent(id)}/accept`, { method: 'POST' });
        toast(`${r.kotNumber} accepted for Table ${r.table}!`, 'success');
      } else if (action === 'serve') {
        const r = await api(`/api/orders/${encodeURIComponent(id)}/serve`, { method: 'POST' });
        toast(`${r.kotNumber} marked Served!`, 'success');
      } else if (action === 'cancel') {
        if (!confirm('Cancel this pending order?')) return;
        await api(`/api/orders/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
        toast('Order cancelled.', 'warning');
      } else if (action === 'edit') {
        return startEditingOrder(id);
      } else if (action === 'request-bill' || action === 'request') {
        await api(`/api/tables/${table}/request-bill`, { method: 'POST' });
        toast(`Bill requested for Table ${table}!`, 'bill');
      } else if (action === 'clear-table' || action === 'clear') {
        if (!confirm(`Mark Table ${table} billed & clear it for the next guests?`)) return;
        await api(`/api/tables/${table}/bill-clear`, { method: 'POST', body: '{}' });
        toast(`Table ${table} billed & cleared!`, 'success');
      }
      await loadOrdersAndBills();
      if (!els.tableModal.classList.contains('hidden')) openTableModal(selectedTable);
    } catch (err) {
      toast(err.message, 'error');
      await loadOrdersAndBills();
    }
  }

  async function loadMenu() {
    menuItems = await api('/api/menu');
    renderCategoryTabs();
    renderMenu();
  }

  async function loadOrdersAndBills() {
    const [oRes, bRes] = await Promise.all([api('/api/orders'), api('/api/bill-requests')]);
    orders = oRes;
    billRequests = bRes || {};
    renderAll();
  }

  // --- Events ---
  els.waiterNameBtn.addEventListener('click', () => {
    const next = prompt('Enter your waiter name (shown on orders at the counter):', waiterName);
    if (next === null) return;
    waiterName = next.trim().slice(0, 40);
    try { localStorage.setItem(WAITER_NAME_KEY, waiterName); } catch {}
    updateWaiterNameUi();
    toast(waiterName ? `Waiter set to ${waiterName}` : 'Waiter name cleared', 'info');
  });

  els.autoKotChk.addEventListener('change', () => {
    autoKotDefault = els.autoKotChk.checked;
    try { localStorage.setItem(AUTO_KOT_KEY, String(autoKotDefault)); } catch {}
    renderCartBar();
  });

  document.querySelector('.waiter-bottom-nav').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-wtab]');
    if (!btn) return;
    switchTab(btn.dataset.wtab);
  });

  els.refreshTablesBtn.addEventListener('click', () => loadOrdersAndBills().catch((e) => toast(e.message, 'error')));

  els.waiterTableGrid.addEventListener('click', (e) => {
    const tile = e.target.closest('button[data-table-tile]');
    if (!tile) return;
    openTableModal(Number(tile.dataset.tableTile));
  });

  els.waiterTableStrip.addEventListener('click', (e) => {
    const chip = e.target.closest('button[data-select-table]');
    if (!chip) return;
    const t = Number(chip.dataset.selectTable);
    if (editingOrderId && t !== selectedTable) {
      if (!confirm('Cancel editing current order and switch table?')) return;
      stopEditingOrder();
    }
    selectedTable = t;
    renderTableStrip();
    renderCartBar();
  });

  els.openTableDetailBtn.addEventListener('click', () => openTableModal(selectedTable));
  els.closeTableModalBtn.addEventListener('click', () => els.tableModal.classList.add('hidden'));
  els.tableModal.addEventListener('click', (e) => {
    if (e.target === els.tableModal) els.tableModal.classList.add('hidden');
    const btn = e.target.closest('button[data-tm-action]');
    if (!btn) return;
    performOrderAction(btn.dataset.tmAction, btn.dataset.id, Number(btn.dataset.table));
  });
  els.tableModalAddBtn.addEventListener('click', () => {
    els.tableModal.classList.add('hidden');
    switchTab('order');
    renderTableStrip();
  });

  els.menuSearch.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderMenu();
  });

  els.categoryTabs.addEventListener('click', (e) => {
    if (didDragTabs) { didDragTabs = false; return; }
    const btn = e.target.closest('button[data-cat]');
    if (!btn) return;
    selectedCategory = btn.dataset.cat;
    renderCategoryTabs();
    renderMenu();
    const activeBtn = els.categoryTabs.querySelector('.tab-btn.active');
    if (activeBtn && activeBtn.scrollIntoView) {
      activeBtn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  });

  els.tabsPrevBtn.addEventListener('click', () => els.categoryTabs.scrollBy({ left: -180, behavior: 'smooth' }));
  els.tabsNextBtn.addEventListener('click', () => els.categoryTabs.scrollBy({ left: 180, behavior: 'smooth' }));
  els.categoryTabs.addEventListener('scroll', updateTabArrows, { passive: true });
  window.addEventListener('resize', updateTabArrows);
  els.categoryTabs.addEventListener('wheel', (e) => {
    if (els.categoryTabs.scrollWidth <= els.categoryTabs.clientWidth) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      els.categoryTabs.scrollLeft += e.deltaY;
    }
  }, { passive: false });

  let isDraggingTabs = false;
  let didDragTabs = false;
  let dragStartX = 0;
  let dragStartScroll = 0;
  els.categoryTabs.addEventListener('mousedown', (e) => {
    isDraggingTabs = true; didDragTabs = false;
    dragStartX = e.pageX; dragStartScroll = els.categoryTabs.scrollLeft;
    els.categoryTabs.classList.add('dragging');
  });
  window.addEventListener('mousemove', (e) => {
    if (!isDraggingTabs) return;
    const dx = e.pageX - dragStartX;
    if (Math.abs(dx) > 5) didDragTabs = true;
    els.categoryTabs.scrollLeft = dragStartScroll - dx;
  });
  window.addEventListener('mouseup', () => {
    if (!isDraggingTabs) return;
    isDraggingTabs = false;
    els.categoryTabs.classList.remove('dragging');
  });

  els.menuContainer.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const { action, id } = btn.dataset;
    if (action === 'add' || action === 'inc') updateQty(id, 1);
    if (action === 'dec') updateQty(id, -1);
  });

  els.openCartBtn.addEventListener('click', () => {
    renderCartModal();
    els.cartModal.classList.remove('hidden');
  });
  els.closeCartBtn.addEventListener('click', () => els.cartModal.classList.add('hidden'));
  els.cartModal.addEventListener('click', (e) => {
    if (e.target === els.cartModal) els.cartModal.classList.add('hidden');
    const btn = e.target.closest('button[data-modal-action]');
    if (!btn) return;
    updateQty(btn.dataset.id, btn.dataset.modalAction === 'inc' ? 1 : -1);
  });
  els.clearCartBtn.addEventListener('click', () => {
    if (editingOrderId) stopEditingOrder();
    else { cart.clear(); els.orderNote.value = ''; els.cartModal.classList.add('hidden'); renderMenu(); renderCartBar(); }
  });
  els.cancelEditBtn.addEventListener('click', stopEditingOrder);
  els.submitOrderBtn.addEventListener('click', submitOrder);

  els.subtabItemsBtn.addEventListener('click', () => {
    neededSubtab = 'items';
    els.neededItemsPanel.classList.remove('hidden');
    els.neededKotsPanel.classList.add('hidden');
    els.subtabItemsBtn.style.background = 'var(--text)';
    els.subtabItemsBtn.style.color = '#fff';
    els.subtabKotsBtn.style.background = '';
    els.subtabKotsBtn.style.color = '';
  });
  els.subtabKotsBtn.addEventListener('click', () => {
    neededSubtab = 'kots';
    els.neededItemsPanel.classList.add('hidden');
    els.neededKotsPanel.classList.remove('hidden');
    els.subtabKotsBtn.style.background = 'var(--text)';
    els.subtabKotsBtn.style.color = '#fff';
    els.subtabItemsBtn.style.background = '';
    els.subtabItemsBtn.style.color = '';
  });
  els.neededKotsPanel.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-kot-action]');
    if (!btn) return;
    performOrderAction(btn.dataset.kotAction, btn.dataset.id);
  });

  els.waiterBillsList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-bill-action]');
    if (!btn) return;
    const { billAction, table } = btn.dataset;
    const t = Number(table);
    if (billAction === 'add') {
      selectedTable = t;
      switchTab('order');
      renderTableStrip();
      return;
    }
    performOrderAction(billAction, null, t);
  });

  // Init
  updateWaiterNameUi();
  Promise.all([
    api('/api/info').then((info) => {
      if (info.settings) {
        els.restaurantName.textContent = info.settings.restaurantName || 'Mami Tiffen Stall';
        tableCount = Number(info.settings.tableCount) || 10;
        categoryOrder = Array.isArray(info.settings.categoryOrder) ? info.settings.categoryOrder : [];
      }
    }),
    loadMenu(),
    loadOrdersAndBills()
  ]).catch((err) => toast(err.message, 'error'));

  connectEvents(
    {
      menu_updated: () => loadMenu(),
      settings_updated: (s) => {
        if (!s) return;
        if (s.restaurantName) els.restaurantName.textContent = s.restaurantName;
        if (s.tableCount) tableCount = Number(s.tableCount);
        if (Array.isArray(s.categoryOrder)) categoryOrder = s.categoryOrder;
        renderAll();
      },
      order_created: () => { vibrate(30); loadOrdersAndBills(); },
      order_updated: () => loadOrdersAndBills(),
      order_accepted: () => loadOrdersAndBills(),
      order_served: () => loadOrdersAndBills(),
      order_cancelled: () => loadOrdersAndBills(),
      bill_requested: (b) => { vibrate([60, 40, 60]); toast(`Bill requested — Table ${b.table}!`, 'bill'); loadOrdersAndBills(); },
      table_cleared: () => loadOrdersAndBills(),
      day_flushed: () => loadOrdersAndBills()
    },
    (connected) => els.liveDot.classList.toggle('offline', !connected)
  );
})();
