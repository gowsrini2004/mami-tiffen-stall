(function () {
  const { formatCurrency, formatTime, escapeHtml, api, toast, connectEvents } = App;

  let restaurantName = 'Mami Tiffen Stall';
  let tableCount = 10;
  let menuItems = [];
  let categoryOrder = [];
  let orders = [];
  let billRequests = {};
  let waiterCall = null;
  let waiterAlertCtx = null;
  let waiterRepeatTimer = null;

  // Extra split seats opened locally by waiter (merged with any active seats from server)
  let localSplitSeats = {}; // { [tableNum]: ['A', 'B'] }

  let view = 'tables'; // 'tables' | 'order'
  let mainSubtab = 'tables'; // 'tables' | 'kots' | 'off'
  let kotListExpanded = false; // keep KOTs collapsed by default so menu fits cleanly on mobile
  let currentTable = 1;
  let currentSeat = ''; // '' or 'A', 'B', ...
  let selectedCategory = 'All';
  let searchQuery = '';
  let cart = new Map(); // itemId -> qty
  let editingOrderId = null;

  const els = {
    backBtn: document.getElementById('back-to-tables-btn'),
    headerTitle: document.getElementById('header-title'),
    headerSub: document.getElementById('header-sub'),
    liveDot: document.getElementById('live-dot'),
    removeSeatBtn: document.getElementById('remove-seat-btn'),
    splitSeatBtn: document.getElementById('split-seat-btn'),
    counterLink: document.getElementById('counter-link'),
    waiterCallBanner: document.getElementById('waiter-call-banner'),
    screenTables: document.getElementById('screen-tables'),
    screenTableOrder: document.getElementById('screen-table-order'),
    mainTabTables: document.getElementById('main-tab-tables'),
    mainTabKots: document.getElementById('main-tab-kots'),
    mainTabOff: document.getElementById('main-tab-off'),
    pendingKotCount: document.getElementById('pending-kot-count'),
    offCount: document.getElementById('off-count'),
    refreshBtn: document.getElementById('refresh-btn'),
    tablesGrid: document.getElementById('tables-grid'),
    openKotsPanel: document.getElementById('open-kots-panel'),
    offItemsPanel: document.getElementById('off-items-panel'),
    seatSwitcher: document.getElementById('seat-switcher'),
    tableKotCard: document.getElementById('table-kot-card'),
    editingBanner: document.getElementById('editing-banner'),
    editingKotLabel: document.getElementById('editing-kot-label'),
    cancelEditBtn: document.getElementById('cancel-edit-btn'),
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
    cartModal: document.getElementById('cart-modal'),
    cartModalTitle: document.getElementById('cart-modal-title'),
    cartModalSub: document.getElementById('cart-modal-sub'),
    closeCartBtn: document.getElementById('close-cart-btn'),
    cartItemsList: document.getElementById('cart-items-list'),
    orderNote: document.getElementById('order-note'),
    modalTotal: document.getElementById('modal-total'),
    clearCartBtn: document.getElementById('clear-cart-btn'),
    submitKotBtn: document.getElementById('submit-kot-btn')
  };

  function normSeat(seat) {
    return String(seat || '').trim().toUpperCase();
  }

  function makeSeatKey(table, seat = '') {
    const s = normSeat(seat);
    return s ? `${table}-${s}` : String(table);
  }

  function displayTableLabel(table, seat = '') {
    const s = normSeat(seat);
    return s ? `Table ${table} · ${s}` : `Table ${table}`;
  }

  function shortTableLabel(table, seat = '') {
    const s = normSeat(seat);
    return s ? `T${table} · ${s}` : `T${table}`;
  }

  function getActiveOrdersFor(table, seat = '') {
    const s = normSeat(seat);
    return orders
      .filter((o) => o.table === table && normSeat(o.seat) === s && ['pending', 'accepted', 'served'].includes(o.status))
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  }

  function getSeatsForTable(table) {
    const seats = new Set();
    for (const o of orders) {
      if (o.table === table && ['pending', 'accepted', 'served'].includes(o.status)) {
        const s = normSeat(o.seat);
        if (s) seats.add(s);
      }
    }
    for (const key of Object.keys(billRequests)) {
      const req = billRequests[key];
      if (req && req.table === table && normSeat(req.seat)) {
        seats.add(normSeat(req.seat));
      }
    }
    for (const s of localSplitSeats[table] || []) {
      seats.add(normSeat(s));
    }
    return [...seats].sort();
  }

  function getSeatStats(table, seat = '') {
    const active = getActiveOrdersFor(table, seat);
    const key = makeSeatKey(table, seat);
    const billReq = billRequests[key] || null;
    const kotCount = active.length;
    const total = active.reduce((sum, o) => sum + (Number(o.total) || 0), 0);
    const hasPending = active.some((o) => o.status === 'pending');
    const hasPreparing = active.some((o) => o.status === 'accepted');
    const confirmedCount = active.filter((o) => o.status === 'accepted' || o.status === 'served').length;

    let state = 'free';
    if (billReq) state = 'bill';
    else if (hasPending) state = 'pending';
    else if (hasPreparing) state = 'kitchen';
    else if (kotCount > 0) state = 'served';

    return { table, seat: normSeat(seat), seatKey: key, active, billReq, kotCount, confirmedCount, total, state };
  }

  function getNextSeatLetter(table) {
    const used = new Set(getSeatsForTable(table));
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for (const ch of letters) {
      if (!used.has(ch)) return ch;
    }
    return String(used.size + 1);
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

  // --- Screen 1: Tables Grid ---
  function renderOpenKotsPanel() {
    const openKots = orders
      .filter((o) => o.status === 'pending' || o.status === 'accepted')
      .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));

    if (els.pendingKotCount) els.pendingKotCount.textContent = openKots.length;

    if (openKots.length === 0) {
      els.openKotsPanel.innerHTML = `
        <div class="empty-state">
          <strong>All caught up!</strong><br/>
          No pending or preparing KOTs right now.
        </div>
      `;
      return;
    }

    els.openKotsPanel.innerHTML = openKots
      .map((o) => {
        const isPreparing = o.status === 'accepted';
        const label = o.kotNumber || o.orderCode;
        const st = getSeatStats(o.table, o.seat);
        const tblText = shortTableLabel(o.table, o.seat);
        const itemsHtml = o.items
          .map((i) => `<div style="display:flex;justify-content:space-between;gap:0.4rem;padding:0.12rem 0;"><span><strong>${i.qty}×</strong> ${escapeHtml(i.name)} <span class="tamil">(${escapeHtml(i.nameTa)})</span></span><span class="muted">${formatCurrency(i.lineTotal)}</span></div>`)
          .join('');

        return `
          <div class="round-box ${o.status === 'pending' ? 'pending' : ''}" style="margin-bottom:0.65rem;padding:0.75rem 0.85rem;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:0.4rem;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap;">
                <button type="button" class="badge badge-table" style="border:none;cursor:pointer;" data-open-table="${o.table}" data-open-seat="${escapeHtml(normSeat(o.seat))}">${escapeHtml(tblText)}</button>
                <strong style="font-size:0.9rem;">${escapeHtml(label)}</strong>
                <span class="muted" style="font-size:0.74rem;">${formatTime(o.createdAt)}</span>
              </div>
              <div style="display:flex;align-items:center;gap:0.4rem;">
                <span class="badge ${isPreparing ? 'badge-accepted' : 'badge-pending'}">${isPreparing ? 'Kitchen' : 'Pending'}</span>
                <strong style="font-size:0.92rem;">${formatCurrency(o.total)}</strong>
              </div>
            </div>
            <div style="font-size:0.84rem;margin-top:0.45rem;padding-top:0.4rem;border-top:1px dashed rgba(0,0,0,0.12);">
              ${itemsHtml}
            </div>
            ${o.note ? `<div class="muted" style="font-size:0.76rem;font-style:italic;margin-top:0.25rem;">Note: ${escapeHtml(o.note)}</div>` : ''}
            <div style="display:flex;gap:0.45rem;margin-top:0.55rem;">
              ${isPreparing ? `<button type="button" class="btn btn-success btn-sm" style="flex:1;" data-pk-serve="${escapeHtml(o.id)}">✓ Served</button>` : ''}
              ${!st.billReq ? `<button type="button" class="btn btn-sm" style="flex:1;" data-pk-edit="${escapeHtml(o.id)}">Edit</button>` : ''}
              ${!st.billReq ? `<button type="button" class="btn btn-danger btn-sm" data-pk-cancel="${escapeHtml(o.id)}" data-pk-label="${escapeHtml(label)}" data-pk-table="${escapeHtml(displayTableLabel(o.table, o.seat))}">Cancel</button>` : ''}
            </div>
          </div>
        `;
      })
      .join('');
  }

  function renderOffItems() {
    const offItems = menuItems.filter((m) => !m.available);
    els.offCount.textContent = offItems.length;

    if (offItems.length === 0) {
      els.offItemsPanel.innerHTML = `
        <div class="empty-state">
          <strong>All items are currently ON / Available!</strong><br/>
          When the admin turns any dish OFF, it will appear here immediately.
        </div>
      `;
      return;
    }

    els.offItemsPanel.innerHTML = `
      <div class="swiggy-list">
        ${offItems
          .map(
            (item) => `
              <div class="swiggy-item unavailable" style="opacity:0.9;">
                <div class="swiggy-item-left">
                  <div class="swiggy-name">${escapeHtml(item.name)}</div>
                  <div class="swiggy-tamil tamil">${escapeHtml(item.nameTa)}</div>
                  <div class="muted" style="font-size:0.78rem;margin-top:0.2rem;">${escapeHtml(item.category)} · ${formatCurrency(item.price)}</div>
                </div>
                <span class="badge badge-off">OFF</span>
              </div>
            `
          )
          .join('')}
      </div>
    `;
  }

  function playWaiterRingSound() {
    try {
      if (navigator.vibrate) navigator.vibrate([120, 80, 120, 80, 180]);
      if (!waiterAlertCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (Ctx) waiterAlertCtx = new Ctx();
      }
      if (!waiterAlertCtx) return;
      if (waiterAlertCtx.state === 'suspended') waiterAlertCtx.resume().catch(() => {});
      const t0 = waiterAlertCtx.currentTime;
      const playBeep = (freq, start, dur) => {
        const osc = waiterAlertCtx.createOscillator();
        const g = waiterAlertCtx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, t0 + start);
        g.gain.setValueAtTime(0.001, t0 + start);
        g.gain.exponentialRampToValueAtTime(0.45, t0 + start + 0.02);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + start + dur);
        osc.connect(g);
        g.connect(waiterAlertCtx.destination);
        osc.start(t0 + start);
        osc.stop(t0 + start + dur + 0.02);
      };
      playBeep(988, 0, 0.22);
      playBeep(1318, 0.2, 0.28);
      playBeep(1568, 0.42, 0.4);
    } catch {}
  }

  document.addEventListener('pointerdown', () => {
    if (!waiterAlertCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) waiterAlertCtx = new Ctx();
    }
    if (waiterAlertCtx && waiterAlertCtx.state === 'suspended') waiterAlertCtx.resume().catch(() => {});
  }, { once: true });

  function syncWaiterCallTimer() {
    const hasCall = Boolean(waiterCall && waiterCall.active);
    if (hasCall && !waiterRepeatTimer) {
      waiterRepeatTimer = setInterval(() => {
        if (waiterCall && waiterCall.active) playWaiterRingSound();
      }, 8000);
    } else if (!hasCall && waiterRepeatTimer) {
      clearInterval(waiterRepeatTimer);
      waiterRepeatTimer = null;
    }
  }

  function renderWaiterCallBanner() {
    syncWaiterCallTimer();

    if (!waiterCall || !waiterCall.active) {
      els.waiterCallBanner.classList.add('hidden');
      els.waiterCallBanner.innerHTML = '';
      return;
    }

    els.waiterCallBanner.classList.remove('hidden');
    els.waiterCallBanner.innerHTML = `
      <div class="alert-banner kot" style="margin-bottom:0.45rem;">
        <div>
          <strong>🔔 Customer rang waiter — check the tables!</strong>
          <span style="font-size:0.78rem;opacity:0.9;margin-left:0.35rem;">${formatTime(waiterCall.calledAt)}</span>
        </div>
        <button type="button" class="btn btn-sm" id="ack-waiter-btn" style="background:#fff;color:#991b1b;border:none;">
          ✓ Going
        </button>
      </div>
    `;
  }

  function buildTableTileHtml(st) {
    const kotLabel = st.kotCount === 0 ? 'Free' : `${st.kotCount} KOT${st.kotCount > 1 ? 's' : ''}`;
    const statusText = st.billReq
      ? '🧾 Bill'
      : st.state === 'pending'
      ? 'Pend'
      : st.state === 'kitchen'
      ? 'Kit'
      : st.state === 'served'
      ? 'Srv'
      : '';

    return `
      <button type="button" class="waiter-table-tile state-${st.state}" data-open-table="${st.table}" data-open-seat="${escapeHtml(st.seat)}">
        <div class="waiter-table-num">${escapeHtml(shortTableLabel(st.table, st.seat))}</div>
        <div class="waiter-table-state" style="color:${st.billReq ? 'var(--purple)' : st.kotCount > 0 ? 'var(--text)' : 'var(--text-muted)'};">
          ${escapeHtml(kotLabel)}${statusText && st.kotCount > 0 ? ` · ${escapeHtml(statusText)}` : ''}
        </div>
        <div class="waiter-table-total ${st.total === 0 ? 'muted' : ''}" style="${st.total === 0 ? 'font-weight:600;' : ''}">
          ${st.total > 0 ? formatCurrency(st.total) : '—'}
        </div>
      </button>
    `;
  }

  function renderFloorSlot(t) {
    const splitSeats = getSeatsForTable(t);
    const mainStats = getSeatStats(t, '');
    const tilesToShow = [];
    if (splitSeats.length === 0 || mainStats.kotCount > 0) {
      tilesToShow.push(mainStats);
    }
    for (const s of splitSeats) {
      tilesToShow.push(getSeatStats(t, s));
    }
    const isSplit = tilesToShow.length > 1;
    return `<div class="floor-slot ${isSplit ? 'is-split' : ''}">${tilesToShow.map(buildTableTileHtml).join('')}</div>`;
  }

  function renderTablesGrid() {
    // Exact AC HALL layout matching the stall floor plan:
    // Row 1: T1 | T2 (wide) | T3
    // Row 2: T4 | T5 (wide) | T6
    // Row 3: Door/AC HALL | T7 (wide) | T8
    const hallHtml = `
      <div class="ac-hall-wrap" style="grid-column:1/-1;">
        <div class="ac-hall-grid">
          ${renderFloorSlot(1)}
          ${renderFloorSlot(2)}
          ${renderFloorSlot(3)}
          ${renderFloorSlot(4)}
          ${renderFloorSlot(5)}
          ${renderFloorSlot(6)}
          <div class="ac-hall-door-cell">
            <div class="ac-hall-door-marker" aria-hidden="true"></div>
            <div class="ac-hall-door-label">← Door</div>
            <div class="ac-hall-name">AC HALL</div>
          </div>
          ${renderFloorSlot(7)}
          ${renderFloorSlot(8)}
        </div>
      </div>
    `;

    // Render any extra tables beyond 8 cleanly below the AC HALL plan
    let extrasHtml = '';
    if (tableCount > 8) {
      const extraSlots = [];
      for (let t = 9; t <= tableCount; t++) {
        extraSlots.push(renderFloorSlot(t));
      }
      extrasHtml = `
        <div style="grid-column:1/-1;">
          <div class="other-tables-title">Other Tables</div>
          <div class="waiter-table-grid">${extraSlots.join('')}</div>
        </div>
      `;
    }

    els.tablesGrid.style.display = 'block';
    els.tablesGrid.innerHTML = hallHtml + extrasHtml;
  }

  // --- Screen 2: Single Table / Seat View ---
  function renderSeatSwitcher() {
    const splitSeats = getSeatsForTable(currentTable);
    if (splitSeats.length === 0) {
      els.seatSwitcher.classList.add('hidden');
      els.seatSwitcher.innerHTML = '';
      return;
    }

    const mainStats = getSeatStats(currentTable, '');
    const options = [];
    if (mainStats.kotCount > 0 || currentSeat === '') {
      options.push({ seat: '', label: `T${currentTable}`, stats: mainStats });
    }
    for (const s of splitSeats) {
      options.push({ seat: s, label: `T${currentTable} · ${s}`, stats: getSeatStats(currentTable, s) });
    }

    els.seatSwitcher.classList.remove('hidden');
    els.seatSwitcher.innerHTML = options
      .map((opt) => {
        const isActive = opt.seat === currentSeat;
        const kotTxt = opt.stats.kotCount > 0 ? ` (${opt.stats.kotCount})` : '';
        const cls = ['table-chip', isActive ? 'active' : opt.stats.billReq ? 'has-bill' : opt.stats.kotCount > 0 ? 'has-active' : ''].join(' ');
        return `<button type="button" class="${cls}" data-switch-seat="${escapeHtml(opt.seat)}">${escapeHtml(opt.label + kotTxt)}</button>`;
      })
      .join('');
  }

  function renderTableKotCard() {
    const st = getSeatStats(currentTable, currentSeat);
    if (st.kotCount === 0) {
      els.tableKotCard.classList.add('hidden');
      els.tableKotCard.innerHTML = '';
      return;
    }

    const kitchenCount = st.active.filter((o) => o.status === 'accepted').length;
    const servedCount = st.active.filter((o) => o.status === 'served').length;
    const pendingCount = st.active.filter((o) => o.status === 'pending').length;

    const roundsHtml = st.active
      .map((o) => {
        const isServed = o.status === 'served';
        const isPreparing = o.status === 'accepted';
        const label = o.kotNumber || o.orderCode;
        const itemsHtml = o.items
          .map((i) => `<div style="display:flex;justify-content:space-between;gap:0.4rem;padding:0.12rem 0;"><span><strong>${i.qty}×</strong> ${escapeHtml(i.name)}</span><span class="muted">${formatCurrency(i.lineTotal)}</span></div>`)
          .join('');
        return `
          <div class="round-box ${o.status === 'pending' ? 'pending' : ''}" style="padding:0.65rem 0.72rem;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:0.4rem;flex-wrap:wrap;">
              <div style="display:flex;align-items:center;gap:0.35rem;flex-wrap:wrap;">
                <strong style="font-size:0.88rem;">${escapeHtml(label)}</strong>
                <span class="muted" style="font-size:0.72rem;">${formatTime(o.createdAt)}</span>
                <span class="badge ${isServed ? 'badge-served' : isPreparing ? 'badge-accepted' : 'badge-pending'}">
                  ${isServed ? '✓ Served' : isPreparing ? 'Kitchen' : 'Pending'}
                </span>
              </div>
              <strong style="font-size:0.9rem;">${formatCurrency(o.total)}</strong>
            </div>
            <div style="font-size:0.82rem;margin-top:0.35rem;padding-top:0.3rem;border-top:1px dashed rgba(0,0,0,0.12);">
              ${itemsHtml}
            </div>
            ${o.note ? `<div class="muted" style="font-size:0.74rem;font-style:italic;margin-top:0.18rem;">Note: ${escapeHtml(o.note)}</div>` : ''}
            ${
              !st.billReq || isPreparing
                ? `<div style="display:flex;gap:0.4rem;margin-top:0.5rem;">
                     ${isPreparing ? `<button type="button" class="btn btn-success btn-sm" style="flex:1;" data-serve-id="${escapeHtml(o.id)}">✓ Served</button>` : ''}
                     ${!st.billReq ? `<button type="button" class="btn btn-sm" style="flex:1;" data-edit-id="${escapeHtml(o.id)}">Edit</button>` : ''}
                     ${(isPreparing || o.status === 'pending') && !st.billReq ? `<button type="button" class="btn btn-danger btn-sm" data-cancel-id="${escapeHtml(o.id)}" data-cancel-label="${escapeHtml(label)}">Cancel</button>` : ''}
                   </div>`
                : ''
            }
          </div>
        `;
      })
      .join('');

    let billBtnHtml = '';
    if (st.confirmedCount > 0) {
      if (st.billReq) {
        // Combine all confirmed (accepted + served) items across every KOT for this table/seat
        const combinedMap = new Map();
        for (const o of st.active) {
          if (o.status !== 'accepted' && o.status !== 'served') continue;
          for (const it of o.items) {
            const prev = combinedMap.get(it.itemId) || { name: it.name, nameTa: it.nameTa, qty: 0, lineTotal: 0 };
            prev.qty += it.qty;
            prev.lineTotal += it.lineTotal;
            combinedMap.set(it.itemId, prev);
          }
        }
        const combinedList = [...combinedMap.values()];
        const finalBillTotal = combinedList.reduce((sum, ci) => sum + ci.lineTotal, 0);
        const combinedRowsHtml = combinedList
          .map(
            (ci) => `
              <div style="display:flex;justify-content:space-between;gap:0.45rem;padding:0.16rem 0;border-bottom:1px dashed rgba(0,0,0,0.08);font-size:0.84rem;">
                <span><strong>${ci.qty} ×</strong> ${escapeHtml(ci.name)} <span class="tamil muted" style="font-size:0.74rem;">${escapeHtml(ci.nameTa)}</span></span>
                <span style="font-weight:700;white-space:nowrap;">${formatCurrency(ci.lineTotal)}</span>
              </div>
            `
          )
          .join('');

        billBtnHtml = `
          <div style="margin-top:0.55rem;padding:0.65rem 0.72rem;border-radius:10px;background:var(--purple-bg);border:1px solid var(--purple-border);">
            <div style="color:var(--purple);font-weight:800;font-size:0.86rem;">🧾 Final Bill Requested (${formatTime(st.billReq.requestedAt)})</div>
            <div style="font-size:0.73rem;color:#5b21b6;margin-top:0.1rem;">New KOT locked. Revoke to edit, or clear once billed.</div>
            <div class="final-bill-box">
              <div class="final-bill-title">Combined Bill (All KOTs)</div>
              ${combinedRowsHtml}
              <div style="display:flex;justify-content:space-between;align-items:center;font-weight:900;font-size:0.98rem;margin-top:0.38rem;padding-top:0.32rem;border-top:1px solid rgba(0,0,0,0.16);">
                <span>Final Total</span>
                <span>${formatCurrency(finalBillTotal)}</span>
              </div>
            </div>
            <div style="display:flex;gap:0.45rem;margin-top:0.55rem;">
              <button type="button" class="btn btn-danger btn-sm" id="revoke-bill-btn" style="flex:1;">↩ Revoke</button>
              <button type="button" class="btn btn-success btn-sm" id="clear-bill-btn" style="flex:1.4;">✅ Billed &amp; Clear</button>
            </div>
          </div>
        `;
      } else {
        billBtnHtml = `
          <button type="button" class="btn btn-purple btn-sm btn-block" id="request-bill-btn" style="margin-top:0.5rem;">
            🧾 Request Bill (${formatCurrency(st.total)})
          </button>
        `;
      }
    }

    const miniPills = [
      pendingCount ? `<span class="badge badge-pending">${pendingCount} Pend</span>` : '',
      kitchenCount ? `<span class="badge badge-accepted">${kitchenCount} Kit</span>` : '',
      servedCount ? `<span class="badge badge-served">${servedCount} Srv</span>` : ''
    ].filter(Boolean).join(' ');

    const isOpen = kotListExpanded;

    els.tableKotCard.classList.remove('hidden');
    els.tableKotCard.innerHTML = `
      <div class="running-bill-card ${st.billReq ? 'bill-requested' : ''}" style="padding:0.65rem 0.78rem;margin-bottom:0.55rem;">
        <button type="button" id="toggle-kot-list-btn" style="width:100%;display:flex;align-items:center;justify-content:space-between;gap:0.4rem;background:none;border:none;padding:0;cursor:pointer;color:inherit;text-align:left;">
          <div style="display:flex;align-items:center;gap:0.35rem;flex-wrap:wrap;min-width:0;">
            <strong style="font-size:0.88rem;">${st.kotCount} KOT${st.kotCount > 1 ? 's' : ''}</strong>
            ${miniPills}
          </div>
          <div style="display:flex;align-items:center;gap:0.45rem;flex-shrink:0;">
            <strong style="font-size:0.98rem;">${formatCurrency(st.total)}</strong>
            <span class="muted" style="font-size:0.78rem;font-weight:800;">${isOpen ? 'Hide ▴' : 'View ▾'}</span>
          </div>
        </button>
        ${isOpen ? `<div style="margin-top:0.5rem;">${roundsHtml}</div>` : ''}
        ${billBtnHtml}
      </div>
    `;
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
    const categories = ['All', ...getOrderedCategories()];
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
      els.menuContainer.innerHTML = `<div class="empty-state" style="margin-top:0.75rem;"><strong>No menu items yet.</strong><br/>Upload the menu in Admin first.</div>`;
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

    const billLocked = Boolean(getSeatStats(currentTable, currentSeat).billReq);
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
        const disabled = isOff || billLocked;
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
              qty > 0 && !billLocked
                ? `<div class="stepper">
                     <button data-action="dec" data-id="${escapeHtml(item.id)}">−</button>
                     <span>${qty}</span>
                     <button data-action="inc" data-id="${escapeHtml(item.id)}" ${isOff ? 'disabled' : ''}>+</button>
                   </div>`
                : `<button class="add-btn" data-action="add" data-id="${escapeHtml(item.id)}" ${disabled ? 'disabled' : ''}>${isOff ? 'OFF' : billLocked ? 'LOCKED' : 'ADD'}</button>`
            }
          </div>
        `;
      }
      html += `</div>`;
    }
    els.menuContainer.innerHTML = html;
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
      const m = menuItems.find((x) => x.id === itemId);
      const fallback = editingOrder ? editingOrder.items.find((i) => i.itemId === itemId) : null;
      const info = m || fallback;
      if (!info) continue;
      const lineTotal = info.price * qty;
      count += qty;
      total += lineTotal;
      items.push({ itemId, name: info.name, nameTa: info.nameTa, price: info.price, qty, lineTotal });
    }
    return { count, total, items };
  }

  function renderCartBar() {
    const billLocked = Boolean(getSeatStats(currentTable, currentSeat).billReq);
    if (billLocked && cart.size > 0) {
      cart.clear();
      editingOrderId = null;
    }
    const editingOrder = getEditingOrder();
    const { count, total } = getCartSummary();
    const show = view === 'order' && count > 0 && !billLocked;

    if (els.editingBanner) {
      if (editingOrder && view === 'order') {
        els.editingBanner.classList.remove('hidden');
        els.editingKotLabel.textContent = editingOrder.kotNumber || editingOrder.orderCode;
        els.openCartBtn.classList.add('editing');
      } else {
        els.editingBanner.classList.add('hidden');
        els.openCartBtn.classList.remove('editing');
      }
    }

    els.cartBar.classList.toggle('hidden', !show);
    if (count > 0) {
      els.cartCount.textContent = count;
      els.cartTotal.textContent = formatCurrency(total);
      els.cartBarSub.textContent = editingOrder
        ? `Editing ${editingOrder.kotNumber || editingOrder.orderCode} · tap to save`
        : `${displayTableLabel(currentTable, currentSeat)} · tap to send KOT`;
    }
  }

  function renderCartModal() {
    const { items, total } = getCartSummary();
    const editingOrder = getEditingOrder();
    els.cartModalTitle.textContent = editingOrder
      ? `Edit ${editingOrder.kotNumber || editingOrder.orderCode}`
      : 'Confirm KOT';
    els.submitKotBtn.textContent = editingOrder ? 'Save KOT Changes' : 'Generate & Send KOT';
    els.cartModalSub.textContent = displayTableLabel(currentTable, currentSeat);
    els.cartItemsList.innerHTML =
      items.length === 0
        ? `<div class="empty-state" style="padding:1rem;">No items selected.</div>`
        : items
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
    els.modalTotal.textContent = formatCurrency(total);
    els.submitKotBtn.disabled = items.length === 0;
  }

  function updateHeader() {
    if (view === 'tables') {
      els.backBtn.classList.add('hidden');
      els.removeSeatBtn.classList.add('hidden');
      els.splitSeatBtn.classList.add('hidden');
      els.counterLink.classList.remove('hidden');
      els.headerTitle.textContent = restaurantName;
      els.headerSub.textContent = 'Waiter — Select Table';
    } else {
      const st = getSeatStats(currentTable, currentSeat);
      const canRemoveSeat = Boolean(currentSeat) && st.kotCount === 0 && !st.billReq;
      els.backBtn.classList.remove('hidden');
      els.removeSeatBtn.classList.toggle('hidden', !canRemoveSeat);
      els.splitSeatBtn.classList.remove('hidden');
      els.counterLink.classList.add('hidden');
      els.headerTitle.textContent = displayTableLabel(currentTable, currentSeat);
      els.headerSub.textContent = st.kotCount > 0 ? `${st.kotCount} KOT${st.kotCount > 1 ? 's' : ''} · ${formatCurrency(st.total)}` : 'No KOT yet';
    }
  }

  function openTable(table, seat = '') {
    currentTable = table;
    currentSeat = normSeat(seat);
    view = 'order';
    kotListExpanded = false;
    editingOrderId = null;
    cart.clear();
    els.orderNote.value = '';
    els.screenTables.classList.add('hidden');
    els.screenTableOrder.classList.remove('hidden');
    renderAll();
    requestAnimationFrame(updateTabArrows);
  }

  function backToTables() {
    view = 'tables';
    editingOrderId = null;
    cart.clear();
    els.cartModal.classList.add('hidden');
    els.screenTableOrder.classList.add('hidden');
    els.screenTables.classList.remove('hidden');
    renderAll();
  }

  function startEditingOrder(orderId) {
    const o = orders.find((x) => x.id === orderId);
    if (!o) return;
    if (getSeatStats(o.table, o.seat).billReq) {
      return toast('Revoke the bill request first to edit a KOT.', 'warning', 3500);
    }
    editingOrderId = o.id;
    currentTable = o.table;
    currentSeat = normSeat(o.seat);
    cart = new Map();
    for (const it of o.items) cart.set(it.itemId, it.qty);
    els.orderNote.value = o.note || '';
    renderAll();
    renderCartModal();
    els.cartModal.classList.remove('hidden');
  }

  function stopEditingOrder() {
    editingOrderId = null;
    cart.clear();
    els.orderNote.value = '';
    els.cartModal.classList.add('hidden');
    renderAll();
  }

  function renderAll() {
    updateHeader();
    renderWaiterCallBanner();
    renderTablesGrid();
    renderOpenKotsPanel();
    renderOffItems();
    renderSeatSwitcher();
    renderTableKotCard();
    renderCategoryTabs();
    renderMenu();
    renderCartBar();
  }

  function updateQty(itemId, delta) {
    if (getSeatStats(currentTable, currentSeat).billReq) {
      return toast('Bill is requested. Tap Revoke Bill first to add a new KOT.', 'warning', 3500);
    }
    const next = (cart.get(itemId) || 0) + delta;
    if (delta > 0) {
      const m = menuItems.find((x) => x.id === itemId);
      if (m && !m.available) return toast(`${m.name} is turned OFF.`, 'warning');
    }
    if (next <= 0) cart.delete(itemId);
    else if (next <= 99) cart.set(itemId, next);
    renderMenu();
    renderCartBar();
    if (!els.cartModal.classList.contains('hidden')) renderCartModal();
  }

  async function sendKot() {
    const { items } = getCartSummary();
    if (items.length === 0) return;

    els.submitKotBtn.disabled = true;
    try {
      if (editingOrderId) {
        const updated = await api(`/api/orders/${encodeURIComponent(editingOrderId)}`, {
          method: 'PUT',
          body: JSON.stringify({
            byWaiter: true,
            items: items.map((i) => ({ itemId: i.itemId, qty: i.qty })),
            note: els.orderNote.value.trim()
          })
        });
        toast(`${updated.kotNumber || updated.orderCode} updated!`, 'success', 3500);
        stopEditingOrder();
      } else {
        const created = await api('/api/orders', {
          method: 'POST',
          body: JSON.stringify({
            table: currentTable,
            seat: currentSeat,
            source: 'waiter',
            waiterName: 'Waiter',
            autoAccept: true,
            items: items.map((i) => ({ itemId: i.itemId, qty: i.qty })),
            note: els.orderNote.value.trim()
          })
        });
        toast(`${created.kotNumber} sent for ${displayTableLabel(currentTable, currentSeat)}!`, 'success', 3500);
        cart.clear();
        els.orderNote.value = '';
        els.cartModal.classList.add('hidden');
      }
      await loadOrdersAndBills();
    } catch (err) {
      toast(err.message, 'error', 4200);
    } finally {
      els.submitKotBtn.disabled = false;
    }
  }

  async function loadMenu() {
    menuItems = await api('/api/menu');
    for (const itemId of [...cart.keys()]) {
      const m = menuItems.find((x) => x.id === itemId);
      if (!m || !m.available) cart.delete(itemId);
    }
    renderCategoryTabs();
    renderMenu();
    renderCartBar();
  }

  async function loadOrdersAndBills() {
    const [oRes, bRes, wRes] = await Promise.all([
      api('/api/orders?active=true'),
      api('/api/bill-requests'),
      api('/api/waiter-call')
    ]);
    orders = oRes;
    billRequests = bRes || {};
    waiterCall = wRes && wRes.active ? wRes : null;
    renderAll();
  }

  els.waiterCallBanner.addEventListener('click', async (e) => {
    const btn = e.target.closest('#ack-waiter-btn');
    if (!btn) return;
    btn.disabled = true;
    try {
      await api('/api/ack-waiter', { method: 'POST' });
      waiterCall = null;
      toast('Waiter call accepted!', 'success', 2500);
      renderAll();
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  });

  // --- Events ---
  els.backBtn.addEventListener('click', backToTables);
  els.refreshBtn.addEventListener('click', () => loadOrdersAndBills().catch((e) => toast(e.message, 'error')));

  function switchMainSubtab(tab) {
    mainSubtab = tab;
    els.mainTabTables.classList.toggle('active', tab === 'tables');
    els.mainTabKots.classList.toggle('active', tab === 'kots');
    els.mainTabOff.classList.toggle('active', tab === 'off');
    els.tablesGrid.classList.toggle('hidden', tab !== 'tables');
    els.openKotsPanel.classList.toggle('hidden', tab !== 'kots');
    els.offItemsPanel.classList.toggle('hidden', tab !== 'off');
    if (tab === 'kots') renderOpenKotsPanel();
    if (tab === 'off') renderOffItems();
  }

  els.mainTabTables.addEventListener('click', () => switchMainSubtab('tables'));
  els.mainTabKots.addEventListener('click', () => switchMainSubtab('kots'));
  els.mainTabOff.addEventListener('click', () => switchMainSubtab('off'));

  els.openKotsPanel.addEventListener('click', async (e) => {
    const openBtn = e.target.closest('[data-open-table]');
    if (openBtn) {
      openTable(Number(openBtn.dataset.openTable), openBtn.dataset.openSeat || '');
      return;
    }
    const editBtn = e.target.closest('button[data-pk-edit]');
    if (editBtn) {
      const o = orders.find((x) => x.id === editBtn.dataset.pkEdit);
      if (o) {
        openTable(o.table, o.seat);
        startEditingOrder(o.id);
      }
      return;
    }
    const serveBtn = e.target.closest('button[data-pk-serve]');
    if (serveBtn) {
      serveBtn.disabled = true;
      try {
        const res = await api(`/api/orders/${encodeURIComponent(serveBtn.dataset.pkServe)}/serve`, { method: 'POST' });
        toast(`${res.kotNumber} marked Served!`, 'success');
        await loadOrdersAndBills();
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        serveBtn.disabled = false;
      }
      return;
    }
    const cancelBtn = e.target.closest('button[data-pk-cancel]');
    if (cancelBtn) {
      const label = cancelBtn.dataset.pkLabel || 'this KOT';
      const tbl = cancelBtn.dataset.pkTable || '';
      if (!confirm(`Cancel ${label} for ${tbl}?`)) return;
      cancelBtn.disabled = true;
      try {
        await api(`/api/orders/${encodeURIComponent(cancelBtn.dataset.pkCancel)}/cancel`, {
          method: 'POST',
          body: JSON.stringify({ byWaiter: true })
        });
        toast(`${label} cancelled.`, 'warning', 3500);
        await loadOrdersAndBills();
      } catch (err) {
        toast(err.message, 'error', 4000);
      } finally {
        cancelBtn.disabled = false;
      }
    }
  });

  els.removeSeatBtn.addEventListener('click', () => {
    if (!currentSeat) return;
    const st = getSeatStats(currentTable, currentSeat);
    if (st.kotCount > 0 || st.billReq) {
      return toast('Cannot remove a seat that already has KOTs.', 'warning');
    }
    const removed = currentSeat;
    localSplitSeats[currentTable] = (localSplitSeats[currentTable] || []).filter((s) => normSeat(s) !== removed);

    // If only 1 empty seat remains (e.g. A was auto-created with B and has no orders), merge back to normal Table
    const remainingSeats = getSeatsForTable(currentTable);
    if (remainingSeats.length === 1) {
      const only = remainingSeats[0];
      if (getSeatStats(currentTable, only).kotCount === 0 && !getSeatStats(currentTable, only).billReq) {
        localSplitSeats[currentTable] = [];
        currentSeat = '';
        toast(`Removed split seat — back to Table ${currentTable}`, 'info', 2500);
        cart.clear();
        renderAll();
        return;
      }
      currentSeat = only;
    } else {
      currentSeat = remainingSeats[0] || '';
    }

    toast(`Removed ${displayTableLabel(currentTable, removed)}`, 'info', 2500);
    cart.clear();
    renderAll();
  });

  els.splitSeatBtn.addEventListener('click', () => {
    const existing = getSeatsForTable(currentTable);
    const mainStats = getSeatStats(currentTable, '');
    // First split: also create Seat A if empty so waiter clearly sees two separate parties
    if (!localSplitSeats[currentTable]) localSplitSeats[currentTable] = [];
    if (existing.length === 0 && mainStats.kotCount === 0) {
      localSplitSeats[currentTable].push('A', 'B');
      currentSeat = 'B';
      toast(`Split Table ${currentTable} into Seat A & Seat B`, 'info', 3000);
    } else {
      const next = getNextSeatLetter(currentTable);
      localSplitSeats[currentTable].push(next);
      currentSeat = next;
      toast(`Added ${displayTableLabel(currentTable, next)}`, 'info', 2500);
    }
    cart.clear();
    renderAll();
  });

  els.tablesGrid.addEventListener('click', (e) => {
    const tile = e.target.closest('button[data-open-table]');
    if (!tile) return;
    openTable(Number(tile.dataset.openTable), tile.dataset.openSeat || '');
  });

  els.seatSwitcher.addEventListener('click', (e) => {
    const chip = e.target.closest('button[data-switch-seat]');
    if (!chip) return;
    currentSeat = chip.dataset.switchSeat || '';
    cart.clear();
    renderAll();
  });

  els.tableKotCard.addEventListener('click', async (e) => {
    if (e.target.closest('#toggle-kot-list-btn')) {
      kotListExpanded = !kotListExpanded;
      renderTableKotCard();
      return;
    }

    const editBtn = e.target.closest('button[data-edit-id]');
    if (editBtn) return startEditingOrder(editBtn.dataset.editId);

    const serveBtn = e.target.closest('button[data-serve-id]');
    if (serveBtn) {
      serveBtn.disabled = true;
      try {
        const res = await api(`/api/orders/${encodeURIComponent(serveBtn.dataset.serveId)}/serve`, { method: 'POST' });
        toast(`${res.kotNumber} marked Served!`, 'success');
        await loadOrdersAndBills();
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        serveBtn.disabled = false;
      }
      return;
    }

    const cancelBtn = e.target.closest('button[data-cancel-id]');
    if (cancelBtn) {
      const label = cancelBtn.dataset.cancelLabel || 'this KOT';
      if (!confirm(`Cancel ${label} for ${displayTableLabel(currentTable, currentSeat)}?`)) return;
      cancelBtn.disabled = true;
      try {
        await api(`/api/orders/${encodeURIComponent(cancelBtn.dataset.cancelId)}/cancel`, {
          method: 'POST',
          body: JSON.stringify({ byWaiter: true })
        });
        toast(`${label} cancelled.`, 'warning', 3500);
        await loadOrdersAndBills();
      } catch (err) {
        toast(err.message, 'error', 4000);
      } finally {
        cancelBtn.disabled = false;
      }
      return;
    }

    if (e.target.closest('#request-bill-btn')) {
      try {
        await api(`/api/tables/${currentTable}/request-bill`, {
          method: 'POST',
          body: JSON.stringify({ seat: currentSeat })
        });
        toast(`Bill requested for ${displayTableLabel(currentTable, currentSeat)}!`, 'bill', 3500);
        await loadOrdersAndBills();
      } catch (err) {
        toast(err.message, 'error');
      }
      return;
    }

    if (e.target.closest('#revoke-bill-btn')) {
      try {
        await api(`/api/tables/${currentTable}/revoke-bill`, {
          method: 'POST',
          body: JSON.stringify({ seat: currentSeat })
        });
        toast(`Bill request revoked for ${displayTableLabel(currentTable, currentSeat)}.`, 'warning', 3500);
        await loadOrdersAndBills();
      } catch (err) {
        toast(err.message, 'error');
      }
      return;
    }

    if (e.target.closest('#clear-bill-btn')) {
      const label = displayTableLabel(currentTable, currentSeat);
      if (!confirm(`Confirm ${label} is billed and clear it for the next guests?`)) return;
      try {
        await api(`/api/tables/${currentTable}/bill-clear`, {
          method: 'POST',
          body: JSON.stringify({ seat: currentSeat })
        });
        toast(`${label} billed & cleared!`, 'success', 3500);
        await loadOrdersAndBills();
        backToTables();
      } catch (err) {
        toast(err.message, 'error', 4000);
      }
    }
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
    if (editingOrderId) {
      stopEditingOrder();
    } else {
      cart.clear();
      els.orderNote.value = '';
      els.cartModal.classList.add('hidden');
      renderMenu();
      renderCartBar();
    }
  });
  els.cancelEditBtn.addEventListener('click', stopEditingOrder);
  els.submitKotBtn.addEventListener('click', sendKot);

  // Init (PIN-gated so customers cannot open /waiter.html by changing the URL)
  App.ensurePinGate('Waiter Web App').then(() => {
    Promise.all([
      api('/api/info').then((info) => {
        if (info.settings) {
          restaurantName = info.settings.restaurantName || 'Mami Tiffen Stall';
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
          if (s.restaurantName) restaurantName = s.restaurantName;
          if (s.tableCount) tableCount = Number(s.tableCount);
          if (Array.isArray(s.categoryOrder)) categoryOrder = s.categoryOrder;
          renderAll();
        },
        order_created: () => loadOrdersAndBills(),
        order_updated: () => loadOrdersAndBills(),
        order_accepted: () => loadOrdersAndBills(),
        order_served: () => loadOrdersAndBills(),
        order_cancelled: () => loadOrdersAndBills(),
        bill_requested: () => { cart.clear(); loadOrdersAndBills(); },
        bill_revoked: () => loadOrdersAndBills(),
        bill_reopened: () => loadOrdersAndBills(),
        table_cleared: (c) => {
          if (c && c.seat) {
            localSplitSeats[c.table] = (localSplitSeats[c.table] || []).filter((s) => s !== c.seat);
          }
          loadOrdersAndBills();
        },
        day_flushed: () => {
          localSplitSeats = {};
          waiterCall = null;
          loadOrdersAndBills();
        },
        waiter_called: (c) => {
          waiterCall = c && c.active ? c : { active: true, calledAt: new Date().toISOString() };
          playWaiterRingSound();
          toast('🔔 Customer rang waiter — check the tables!', 'error', 5000);
          renderAll();
        },
        waiter_acked: () => {
          waiterCall = null;
          renderAll();
        }
      },
      (connected) => els.liveDot.classList.toggle('offline', !connected)
    );
  });
})();
