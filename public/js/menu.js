(function () {
  const { formatCurrency, formatTime, escapeHtml, api, toast, connectEvents } = App;

  const params = new URLSearchParams(window.location.search);
  const tableParam = Number(params.get('table'));
  const tableNumber = Number.isInteger(tableParam) && tableParam >= 1 ? tableParam : 1;

  let menuItems = [];
  let categoryOrder = [];
  let tableOrders = [];
  let billRequest = null;
  let selectedCategory = 'All';
  let searchQuery = '';
  let cart = new Map(); // itemId -> qty
  let editingOrderId = null;

  const els = {
    restaurantName: document.getElementById('restaurant-name'),
    liveDot: document.getElementById('live-dot'),
    tableBadge: document.getElementById('table-badge'),
    editingBanner: document.getElementById('editing-banner'),
    editingOrderCode: document.getElementById('editing-order-code'),
    cancelEditBtn: document.getElementById('cancel-edit-btn'),
    tableOrdersSection: document.getElementById('table-orders-section'),
    menuSearch: document.getElementById('menu-search'),
    categoryTabs: document.getElementById('category-tabs'),
    tabsPrevBtn: document.getElementById('tabs-prev-btn'),
    tabsNextBtn: document.getElementById('tabs-next-btn'),
    menuContainer: document.getElementById('menu-container'),
    cartBar: document.getElementById('cart-bar'),
    openCartBtn: document.getElementById('open-cart-btn'),
    cartCount: document.getElementById('cart-count'),
    cartTotal: document.getElementById('cart-total'),
    cartBarSub: document.getElementById('cart-bar-sub'),
    cartCtaLabel: document.getElementById('cart-cta-label'),
    cartModal: document.getElementById('cart-modal'),
    cartModalTitle: document.getElementById('cart-modal-title'),
    cartModalSub: document.getElementById('cart-modal-sub'),
    closeCartBtn: document.getElementById('close-cart-btn'),
    cartItemsList: document.getElementById('cart-items-list'),
    orderNote: document.getElementById('order-note'),
    modalTotal: document.getElementById('modal-total'),
    clearCartBtn: document.getElementById('clear-cart-btn'),
    submitOrderBtn: document.getElementById('submit-order-btn')
  };

  els.tableBadge.textContent = `Table ${tableNumber}`;
  document.title = `Table ${tableNumber} — Mami Tiffen Stall`;

  function getMenuItemById(id) {
    return menuItems.find((m) => m.id === id);
  }

  function getEditingOrder() {
    if (!editingOrderId) return null;
    return tableOrders.find((o) => o.id === editingOrderId) || null;
  }

  function getItemQty(itemId) {
    return cart.get(itemId) || 0;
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
      items.push({
        itemId,
        name: info.name,
        nameTa: info.nameTa,
        price: info.price,
        qty,
        lineTotal,
        available: menu ? menu.available : false
      });
    }
    return { count, total, items };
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
      .map(
        (cat) =>
          `<button class="tab-btn ${cat === selectedCategory ? 'active' : ''}" data-cat="${escapeHtml(cat)}">${escapeHtml(cat)}</button>`
      )
      .join('');
    requestAnimationFrame(updateTabArrows);
  }

  function renderMenu() {
    if (menuItems.length === 0) {
      els.menuContainer.innerHTML = `
        <div class="empty-state" style="margin-top:0.75rem;">
          <div style="font-size:1.8rem;margin-bottom:0.35rem;">📋</div>
          <strong>Menu is not uploaded yet</strong>
          <div style="font-size:0.86rem;margin-top:0.25rem;">Please ask staff to upload the menu in the admin page.</div>
        </div>
      `;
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
      els.menuContainer.innerHTML = `<div class="empty-state" style="margin-top:0.75rem;">No dishes match "${escapeHtml(searchQuery)}".</div>`;
      return;
    }

    const grouped = new Map();
    for (const item of filtered) {
      if (!grouped.has(item.category)) grouped.set(item.category, []);
      grouped.get(item.category).push(item);
    }

    const orderedCatKeys = getOrderedCategories().filter((c) => grouped.has(c));
    let html = '';
    for (const category of orderedCatKeys) {
      const items = grouped.get(category);
      html += `
        <div class="category-heading">
          <span>${escapeHtml(category)}</span>
          <span class="category-count">${items.length}</span>
        </div>
        <div class="swiggy-list">
      `;
      for (const item of items) {
        const qty = getItemQty(item.id);
        const isOff = !item.available;
        html += `
          <div class="swiggy-item ${isOff ? 'unavailable' : ''}">
            <div class="swiggy-item-left">
              <div class="swiggy-name">
                <span class="veg-dot"></span>${escapeHtml(item.name)}
              </div>
              <div class="swiggy-tamil tamil">${escapeHtml(item.nameTa)}</div>
              <div class="swiggy-price">
                ${formatCurrency(item.price)}
                ${isOff ? `<span class="badge badge-off" style="margin-left:0.35rem;">Sold Out</span>` : ''}
              </div>
            </div>
            ${
              qty > 0
                ? `<div class="stepper">
                     <button data-action="dec" data-id="${escapeHtml(item.id)}" aria-label="Decrease">−</button>
                     <span>${qty}</span>
                     <button data-action="inc" data-id="${escapeHtml(item.id)}" aria-label="Increase" ${isOff ? 'disabled' : ''}>+</button>
                   </div>`
                : `<button class="add-btn" data-action="add" data-id="${escapeHtml(item.id)}" ${isOff ? 'disabled' : ''}>
                     ${isOff ? 'OFF' : 'ADD'}
                   </button>`
            }
          </div>
        `;
      }
      html += `</div>`;
    }

    els.menuContainer.innerHTML = html;
  }

  function renderTableOrders() {
    const active = tableOrders.filter((o) => ['pending', 'accepted', 'served'].includes(o.status));
    if (active.length === 0) {
      els.tableOrdersSection.classList.add('hidden');
      els.tableOrdersSection.innerHTML = '';
      return;
    }

    const hasPending = active.some((o) => o.status === 'pending');
    const confirmed = active.filter((o) => o.status === 'accepted' || o.status === 'served');
    const confirmedTotal = confirmed.reduce((s, o) => s + (Number(o.total) || 0), 0);
    const grandTotal = active.reduce((s, o) => s + (Number(o.total) || 0), 0);

    const cardClass = billRequest ? 'bill-requested' : hasPending ? 'has-pending' : '';

    const roundsHtml = active
      .map((order) => {
        const isPending = order.status === 'pending';
        const isServed = order.status === 'served';
        const badgeHtml = isPending
          ? `<span class="badge badge-pending">⏳ Waiting</span>`
          : isServed
          ? `<span class="badge badge-served">✓ ${escapeHtml(order.kotNumber)} Served</span>`
          : `<span class="badge badge-accepted">🍳 ${escapeHtml(order.kotNumber)} Preparing</span>`;

        const itemsHtml = order.items
          .map(
            (i) => `
              <div style="display:flex;justify-content:space-between;font-size:0.84rem;padding:0.14rem 0;">
                <span>${i.qty} × ${escapeHtml(i.name)} <span class="tamil">(${escapeHtml(i.nameTa)})</span></span>
                <strong>${formatCurrency(i.lineTotal)}</strong>
              </div>
            `
          )
          .join('');

        return `
          <div class="round-box ${isPending ? 'pending' : ''}">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:0.4rem;flex-wrap:wrap;margin-bottom:0.25rem;">
              <div style="font-size:0.8rem;">
                <strong>${escapeHtml(order.orderCode)}</strong>
                <span class="muted"> · ${formatTime(order.createdAt)}</span>
              </div>
              ${badgeHtml}
            </div>
            ${itemsHtml}
            ${order.note ? `<div class="muted" style="font-size:0.78rem;font-style:italic;margin-top:0.2rem;">Note: ${escapeHtml(order.note)}</div>` : ''}
            ${
              isPending
                ? `<div style="display:flex;gap:0.45rem;margin-top:0.5rem;">
                     <button class="btn btn-sm btn-primary" data-order-action="edit" data-id="${escapeHtml(order.id)}">✏️ Edit Order</button>
                     <button class="btn btn-sm btn-danger" data-order-action="cancel" data-id="${escapeHtml(order.id)}">Cancel</button>
                   </div>`
                : ''
            }
          </div>
        `;
      })
      .join('');

    let billActionHtml = '';
    if (confirmed.length > 0) {
      if (billRequest) {
        billActionHtml = `
          <div style="margin-top:0.7rem;padding:0.65rem 0.8rem;border-radius:10px;background:var(--purple-bg);border:1px solid var(--purple-border);color:var(--purple);font-weight:800;font-size:0.86rem;text-align:center;">
            🧾 Bill Requested (${formatTime(billRequest.requestedAt)}) — Staff will bring your bill shortly!
          </div>
        `;
      } else {
        billActionHtml = `
          <button class="btn btn-purple btn-block" id="request-bill-btn" style="margin-top:0.7rem;">
            🧾 Request for Bill (${formatCurrency(confirmedTotal)})
          </button>
        `;
      }
    }

    els.tableOrdersSection.classList.remove('hidden');
    els.tableOrdersSection.innerHTML = `
      <div class="running-bill-card ${cardClass}">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;">
          <div>
            <strong style="font-size:0.96rem;">Your Table ${tableNumber} Orders</strong>
            <div class="muted" style="font-size:0.76rem;">Stays visible until your table is billed</div>
          </div>
          <div style="text-align:right;">
            <div class="muted" style="font-size:0.7rem;font-weight:700;">TOTAL</div>
            <div style="font-size:1.1rem;font-weight:900;color:var(--text);">${formatCurrency(grandTotal)}</div>
          </div>
        </div>
        ${roundsHtml}
        ${billActionHtml}
      </div>
    `;
  }

  function renderCartBar() {
    const { count, total } = getCartSummary();
    const editingOrder = getEditingOrder();

    if (editingOrder) {
      els.editingBanner.classList.remove('hidden');
      els.editingOrderCode.textContent = editingOrder.orderCode;
      els.openCartBtn.classList.add('editing');
      els.cartBarSub.textContent = `Editing ${editingOrder.orderCode}`;
      els.cartCtaLabel.textContent = 'SAVE CHANGES';
      els.cartModalTitle.textContent = `Edit ${editingOrder.orderCode}`;
      els.submitOrderBtn.textContent = 'Save Order Changes';
    } else {
      els.editingBanner.classList.add('hidden');
      els.openCartBtn.classList.remove('editing');
      els.cartBarSub.textContent = 'Tap to review & place order';
      els.cartCtaLabel.textContent = 'VIEW CART';
      els.cartModalTitle.textContent = 'Your Cart';
      els.submitOrderBtn.textContent = 'Place Order';
    }
    els.cartModalSub.textContent = `Table ${tableNumber}`;

    if (count > 0) {
      els.cartBar.classList.remove('hidden');
      els.cartCount.textContent = count;
      els.cartTotal.textContent = formatCurrency(total);
    } else {
      els.cartBar.classList.add('hidden');
    }
  }

  function renderCartModal() {
    const { items, total } = getCartSummary();
    if (items.length === 0) {
      els.cartItemsList.innerHTML = `<div class="empty-state" style="padding:1rem;">Cart is empty. Add items from the menu.</div>`;
    } else {
      els.cartItemsList.innerHTML = items
        .map(
          (item) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:0.6rem;padding:0.55rem 0;border-bottom:1px dashed var(--border);">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:800;font-size:0.92rem;">${escapeHtml(item.name)}</div>
                <div class="tamil" style="font-size:0.8rem;">${escapeHtml(item.nameTa)}</div>
                <div class="muted" style="font-size:0.78rem;">${formatCurrency(item.price)} each</div>
              </div>
              <div class="stepper" style="min-width:82px;height:32px;">
                <button style="height:32px;" data-modal-action="dec" data-id="${escapeHtml(item.itemId)}">−</button>
                <span style="font-size:0.86rem;">${item.qty}</span>
                <button style="height:32px;" data-modal-action="inc" data-id="${escapeHtml(item.itemId)}">+</button>
              </div>
              <div style="font-weight:800;min-width:54px;text-align:right;font-size:0.9rem;">${formatCurrency(item.lineTotal)}</div>
            </div>
          `
        )
        .join('');
    }
    els.modalTotal.textContent = formatCurrency(total);
    els.submitOrderBtn.disabled = items.length === 0;
  }

  function updateQty(itemId, delta) {
    const current = getItemQty(itemId);
    const next = current + delta;
    if (delta > 0) {
      const menu = getMenuItemById(itemId);
      if (menu && !menu.available) {
        toast(`${menu.name} is sold out / turned OFF.`, 'warning');
        return;
      }
    }
    if (next <= 0) cart.delete(itemId);
    else if (next <= 99) cart.set(itemId, next);

    renderMenu();
    renderCartBar();
    if (!els.cartModal.classList.contains('hidden')) renderCartModal();
  }

  function startEditingOrder(orderId) {
    const order = tableOrders.find((o) => o.id === orderId);
    if (!order || order.status !== 'pending') {
      toast('This order is already accepted and locked.', 'warning');
      return;
    }
    editingOrderId = order.id;
    cart = new Map();
    for (const item of order.items) cart.set(item.itemId, item.qty);
    els.orderNote.value = order.note || '';
    renderMenu();
    renderCartBar();
    renderCartModal();
    els.cartModal.classList.remove('hidden');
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
      table: tableNumber,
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
        toast(`${created.orderCode} sent to counter!`, 'success');
        cart.clear();
        els.orderNote.value = '';
        els.cartModal.classList.add('hidden');
        renderMenu();
        renderCartBar();
      }
      await loadOrdersAndBillStatus();
    } catch (err) {
      toast(err.message, 'error', 4200);
      if (err.status === 409) {
        stopEditingOrder();
        await loadOrdersAndBillStatus();
      }
    } finally {
      els.submitOrderBtn.disabled = false;
    }
  }

  async function cancelOrder(orderId) {
    if (!confirm('Cancel this pending order?')) return;
    try {
      const res = await api(`/api/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST' });
      toast(`${res.orderCode} cancelled.`, 'warning');
      if (editingOrderId === orderId) stopEditingOrder();
      await loadOrdersAndBillStatus();
    } catch (err) {
      toast(err.message, 'error', 4200);
      await loadOrdersAndBillStatus();
    }
  }

  async function requestBill() {
    try {
      billRequest = await api(`/api/tables/${tableNumber}/request-bill`, { method: 'POST' });
      toast('Bill requested! Staff has been alerted.', 'bill', 4500);
      renderTableOrders();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  async function loadMenu() {
    menuItems = await api('/api/menu');
    if (!editingOrderId) {
      for (const itemId of [...cart.keys()]) {
        const m = getMenuItemById(itemId);
        if (!m || !m.available) {
          cart.delete(itemId);
          if (m) toast(`${m.name} is now sold out and removed from cart.`, 'warning');
        }
      }
    }
    renderCategoryTabs();
    renderMenu();
    renderCartBar();
  }

  async function loadOrdersAndBillStatus() {
    const [ordersRes, billReqs] = await Promise.all([
      api(`/api/orders?table=${tableNumber}&active=true`),
      api('/api/bill-requests')
    ]);
    tableOrders = ordersRes;
    billRequest = billReqs[String(tableNumber)] || null;

    if (editingOrderId) {
      const current = tableOrders.find((o) => o.id === editingOrderId);
      if (!current || current.status !== 'pending') {
        toast('Order was accepted & locked! Editing is closed.', 'warning', 4500);
        stopEditingOrder();
      }
    }
    renderTableOrders();
  }

  // Events
  els.menuSearch.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderMenu();
  });

  els.categoryTabs.addEventListener('click', (e) => {
    if (didDragTabs) {
      didDragTabs = false;
      return;
    }
    const btn = e.target.closest('button[data-cat]');
    if (!btn) return;
    selectedCategory = btn.dataset.cat;
    renderCategoryTabs();
    renderMenu();
    // Scroll active tab comfortably into view
    const activeBtn = els.categoryTabs.querySelector('.tab-btn.active');
    if (activeBtn && activeBtn.scrollIntoView) {
      activeBtn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  });

  // Easy horizontal scrolling for category bar (mouse wheel, arrows, drag, resize)
  els.tabsPrevBtn.addEventListener('click', () => {
    els.categoryTabs.scrollBy({ left: -180, behavior: 'smooth' });
  });
  els.tabsNextBtn.addEventListener('click', () => {
    els.categoryTabs.scrollBy({ left: 180, behavior: 'smooth' });
  });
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
    isDraggingTabs = true;
    didDragTabs = false;
    dragStartX = e.pageX;
    dragStartScroll = els.categoryTabs.scrollLeft;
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

  els.tableOrdersSection.addEventListener('click', (e) => {
    if (e.target.closest('#request-bill-btn')) return requestBill();
    const btn = e.target.closest('button[data-order-action]');
    if (!btn) return;
    const { orderAction, id } = btn.dataset;
    if (orderAction === 'edit') startEditingOrder(id);
    if (orderAction === 'cancel') cancelOrder(id);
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
    else {
      cart.clear();
      els.orderNote.value = '';
      els.cartModal.classList.add('hidden');
      renderMenu();
      renderCartBar();
    }
  });
  els.cancelEditBtn.addEventListener('click', stopEditingOrder);
  els.submitOrderBtn.addEventListener('click', submitOrder);

  // Init
  Promise.all([
    api('/api/info').then((info) => {
      if (info.settings) {
        if (info.settings.restaurantName) {
          els.restaurantName.textContent = info.settings.restaurantName;
          document.title = `Table ${tableNumber} — ${info.settings.restaurantName}`;
        }
        if (Array.isArray(info.settings.categoryOrder)) {
          categoryOrder = info.settings.categoryOrder;
          renderCategoryTabs();
          renderMenu();
        }
      }
    }),
    loadMenu(),
    loadOrdersAndBillStatus()
  ]).catch((err) => toast(err.message, 'error'));

  connectEvents(
    {
      menu_updated: () => loadMenu(),
      settings_updated: (s) => {
        if (s && s.restaurantName) els.restaurantName.textContent = s.restaurantName;
        if (s && Array.isArray(s.categoryOrder)) {
          categoryOrder = s.categoryOrder;
          renderCategoryTabs();
          renderMenu();
        }
      },
      order_created: (o) => { if (o.table === tableNumber) loadOrdersAndBillStatus(); },
      order_updated: (o) => { if (o.table === tableNumber) loadOrdersAndBillStatus(); },
      order_accepted: (o) => {
        if (o.table === tableNumber) {
          toast(`Order accepted! ${o.kotNumber} sent to kitchen.`, 'success', 4000);
          loadOrdersAndBillStatus();
        }
      },
      order_served: (o) => {
        if (o.table === tableNumber) {
          toast(`${o.kotNumber} marked served!`, 'success');
          loadOrdersAndBillStatus();
        }
      },
      order_cancelled: (o) => { if (o.table === tableNumber) loadOrdersAndBillStatus(); },
      bill_requested: (b) => { if (b.table === tableNumber) loadOrdersAndBillStatus(); },
      table_cleared: (c) => {
        if (c.table === tableNumber) {
          toast('Thank you! Your table bill has been cleared.', 'success', 4500);
          loadOrdersAndBillStatus();
        }
      },
      day_flushed: () => loadOrdersAndBillStatus()
    },
    (connected) => els.liveDot.classList.toggle('offline', !connected)
  );
})();
