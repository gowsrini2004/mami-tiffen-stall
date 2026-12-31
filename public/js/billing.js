(function () {
  const { formatCurrency, formatTime, escapeHtml, api, toast, connectEvents } = App;

  const PREF_KEY = 'mami_counter_sound_prefs_v1';
  const defaultPrefs = {
    enabled: true,
    kotSound: 'kitchen-bell',
    billSound: 'cash-register',
    volume: 100,
    repeat: true
  };
  let prefs = { ...defaultPrefs };
  try {
    const saved = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
    prefs = { ...defaultPrefs, ...saved };
  } catch {}

  let orders = [];
  let menuItems = [];
  let billRequests = {};
  let waiterCall = null;
  let activeTab = 'all';
  let editingOrder = null;
  let editDraft = new Map(); // itemId -> { itemId, name, nameTa, price, qty }
  let audioCtx = null;
  let repeatTimer = null;

  const els = {
    restaurantName: document.getElementById('restaurant-name'),
    liveDot: document.getElementById('live-dot'),
    soundToggleBtn: document.getElementById('sound-toggle-btn'),
    soundSettingsToggle: document.getElementById('sound-settings-toggle'),
    soundSettingsPanel: document.getElementById('sound-settings-panel'),
    flushDayBtn: document.getElementById('flush-day-btn'),
    waiterCallBanner: document.getElementById('waiter-call-banner'),
    kotAlertBanner: document.getElementById('kot-alert-banner'),
    kotAlertText: document.getElementById('kot-alert-text'),
    jumpPendingBtn: document.getElementById('jump-pending-btn'),
    billAlertBanner: document.getElementById('bill-alert-banner'),
    billAlertText: document.getElementById('bill-alert-text'),
    jumpBillBtn: document.getElementById('jump-bill-btn'),
    statTables: document.getElementById('stat-tables'),
    statPending: document.getElementById('stat-pending'),
    statKitchen: document.getElementById('stat-kitchen'),
    statServed: document.getElementById('stat-served'),
    statBills: document.getElementById('stat-bills'),
    statClearedSales: document.getElementById('stat-cleared-sales'),
    kotSoundSelect: document.getElementById('kot-sound-select'),
    billSoundSelect: document.getElementById('bill-sound-select'),
    testKotSoundBtn: document.getElementById('test-kot-sound-btn'),
    testBillSoundBtn: document.getElementById('test-bill-sound-btn'),
    volumeSlider: document.getElementById('volume-slider'),
    volumeLabel: document.getElementById('volume-label'),
    repeatAlertChk: document.getElementById('repeat-alert-chk'),
    counterTabs: document.getElementById('counter-tabs'),
    tcAll: document.getElementById('tc-all'),
    tcPending: document.getElementById('tc-pending'),
    tcBill: document.getElementById('tc-bill'),
    tcServed: document.getElementById('tc-served'),
    tcCleared: document.getElementById('tc-cleared'),
    refreshBtn: document.getElementById('refresh-btn'),
    tablesContainer: document.getElementById('tables-container'),
    editKotModal: document.getElementById('edit-kot-modal'),
    editKotTitle: document.getElementById('edit-kot-title'),
    editKotSub: document.getElementById('edit-kot-sub'),
    closeEditKotBtn: document.getElementById('close-edit-kot-btn'),
    editKotItems: document.getElementById('edit-kot-items'),
    editKotAddSelect: document.getElementById('edit-kot-add-select'),
    editKotAddBtn: document.getElementById('edit-kot-add-btn'),
    editKotNote: document.getElementById('edit-kot-note'),
    editKotTotal: document.getElementById('edit-kot-total'),
    cancelEditKotBtn: document.getElementById('cancel-edit-kot-btn'),
    saveEditKotBtn: document.getElementById('save-edit-kot-btn')
  };

  function savePrefs() {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
    } catch {}
  }

  function syncPrefsUi() {
    els.soundToggleBtn.textContent = prefs.enabled ? '🔊 Sound ON' : '🔇 Sound OFF';
    els.kotSoundSelect.value = prefs.kotSound;
    els.billSoundSelect.value = prefs.billSound;
    els.volumeSlider.value = prefs.volume;
    els.volumeLabel.textContent = `${prefs.volume}%`;
    els.repeatAlertChk.checked = prefs.repeat;
  }

  // --- Strong Web Audio Synthesis with Compressor Boost ---
  function getAudioOut() {
    if (!audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) audioCtx = new Ctx();
    }
    if (!audioCtx) return null;
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});

    const comp = audioCtx.createDynamicsCompressor();
    comp.threshold.setValueAtTime(-12, audioCtx.currentTime);
    comp.ratio.setValueAtTime(6, audioCtx.currentTime);
    const master = audioCtx.createGain();
    master.gain.setValueAtTime(Math.max(0.05, prefs.volume / 100), audioCtx.currentTime);
    comp.connect(master);
    master.connect(audioCtx.destination);
    return { ctx: audioCtx, out: comp };
  }

  function tone(audio, type, freq, offset, dur, peak = 0.55, slideTo = null) {
    const { ctx, out } = audio;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    const t0 = ctx.currentTime + offset;
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(0.001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(g);
    g.connect(out);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  function playKotSound(force = false) {
    if (!prefs.enabled && !force) return;
    try {
      const a = getAudioOut();
      if (!a) return;
      const s = prefs.kotSound;
      if (s === 'kitchen-bell') {
        tone(a, 'triangle', 1046, 0, 0.35, 0.75);
        tone(a, 'sine', 2093, 0, 0.4, 0.45);
        tone(a, 'triangle', 1046, 0.32, 0.5, 0.75);
        tone(a, 'sine', 2093, 0.32, 0.55, 0.45);
      } else if (s === 'siren-pulse') {
        tone(a, 'sawtooth', 720, 0, 0.22, 0.42, 1180);
        tone(a, 'sawtooth', 1180, 0.24, 0.22, 0.42, 720);
        tone(a, 'sawtooth', 720, 0.48, 0.28, 0.42, 1280);
      } else if (s === 'heavy-double') {
        tone(a, 'square', 880, 0, 0.18, 0.45);
        tone(a, 'square', 880, 0.24, 0.18, 0.45);
        tone(a, 'square', 1175, 0.5, 0.32, 0.5);
      } else {
        // triple-chime
        tone(a, 'triangle', 784, 0, 0.28, 0.65);
        tone(a, 'triangle', 988, 0.2, 0.28, 0.65);
        tone(a, 'triangle', 1318, 0.4, 0.5, 0.7);
      }
    } catch (err) {
      console.warn('KOT sound error:', err);
    }
  }

  function playBillSound(force = false) {
    if (!prefs.enabled && !force) return;
    try {
      const a = getAudioOut();
      if (!a) return;
      const s = prefs.billSound;
      if (s === 'cash-register') {
        tone(a, 'sine', 1568, 0, 0.14, 0.65);
        tone(a, 'triangle', 2093, 0.1, 0.55, 0.75);
        tone(a, 'sine', 2637, 0.1, 0.65, 0.5);
        tone(a, 'triangle', 2093, 0.58, 0.55, 0.65);
      } else if (s === 'classic-phone') {
        for (let i = 0; i < 6; i++) {
          tone(a, 'triangle', i % 2 === 0 ? 1200 : 1520, i * 0.08, 0.075, 0.6);
        }
        for (let i = 0; i < 6; i++) {
          tone(a, 'triangle', i % 2 === 0 ? 1200 : 1520, 0.6 + i * 0.08, 0.075, 0.6);
        }
      } else if (s === 'deep-gong') {
        tone(a, 'sine', 330, 0, 0.9, 0.85, 290);
        tone(a, 'triangle', 660, 0, 0.75, 0.5);
        tone(a, 'sine', 990, 0.02, 0.6, 0.35);
      } else {
        // rising-chime
        tone(a, 'sine', 523, 0, 0.2, 0.65);
        tone(a, 'sine', 659, 0.14, 0.2, 0.65);
        tone(a, 'sine', 784, 0.28, 0.22, 0.65);
        tone(a, 'sine', 1046, 0.42, 0.55, 0.75);
      }
    } catch (err) {
      console.warn('Bill sound error:', err);
    }
  }

  function playSoftUpdate() {
    if (!prefs.enabled) return;
    try {
      const a = getAudioOut();
      if (a) tone(a, 'triangle', 698, 0, 0.22, 0.45);
    } catch {}
  }

  document.addEventListener('pointerdown', () => getAudioOut(), { once: true });

  function updateRepeatTimer() {
    if (repeatTimer) {
      clearInterval(repeatTimer);
      repeatTimer = null;
    }
    if (!prefs.repeat || !prefs.enabled) return;

    repeatTimer = setInterval(() => {
      const hasWaiterCall = Boolean(waiterCall && waiterCall.active);
      const hasPending = orders.some((o) => o.status === 'pending');
      const hasBillReq = Object.keys(billRequests).length > 0;
      if (hasWaiterCall) playKotSound();
      else if (hasBillReq) playBillSound();
      else if (hasPending) playKotSound();
    }, 10000);
  }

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

  function groupOrdersByTable() {
    const map = new Map();
    for (const order of orders) {
      if (!['pending', 'accepted', 'served'].includes(order.status)) continue;
      const seat = normSeat(order.seat);
      const key = makeSeatKey(order.table, seat);
      if (!map.has(key)) {
        map.set(key, {
          table: order.table,
          seat,
          seatKey: key,
          label: displayTableLabel(order.table, seat),
          orders: [],
          billRequest: billRequests[key] || null
        });
      }
      map.get(key).orders.push(order);
    }

    // Sort orders oldest->newest inside each table/seat so KOT-001, KOT-002 appear in order
    const groups = [...map.values()].map((g) => {
      g.orders.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
      g.pendingCount = g.orders.filter((o) => o.status === 'pending').length;
      g.kitchenCount = g.orders.filter((o) => o.status === 'accepted').length;
      g.servedCount = g.orders.filter((o) => o.status === 'served').length;
      g.grandTotal = g.orders.reduce((s, o) => s + (Number(o.total) || 0), 0);
      g.confirmedTotal = g.orders
        .filter((o) => o.status === 'accepted' || o.status === 'served')
        .reduce((s, o) => s + (Number(o.total) || 0), 0);

      // Priority for sorting: bill requested -> pending -> in kitchen -> all served
      g.priority = g.billRequest ? 0 : g.pendingCount > 0 ? 1 : g.kitchenCount > 0 ? 2 : 3;

      // Combined item totals across ALL confirmed (accepted+served) orders for easy billing on other machine
      const itemMap = new Map();
      for (const o of g.orders) {
        if (o.status !== 'accepted' && o.status !== 'served') continue;
        for (const it of o.items) {
          const prev = itemMap.get(it.itemId) || { name: it.name, nameTa: it.nameTa, qty: 0, lineTotal: 0 };
          prev.qty += it.qty;
          prev.lineTotal += it.lineTotal;
          itemMap.set(it.itemId, prev);
        }
      }
      g.combinedItems = [...itemMap.values()];
      return g;
    });

    groups.sort((a, b) => a.priority - b.priority || a.table - b.table || a.seat.localeCompare(b.seat));
    return groups;
  }

  function groupClearedBills() {
    // Group billed orders by seatKey + billedAt so split seats & repeat visits show as separate bills
    const map = new Map();
    for (const o of orders) {
      if (o.status !== 'billed') continue;
      const seat = normSeat(o.seat);
      const seatKey = makeSeatKey(o.table, seat);
      const key = `${seatKey}__${o.billedAt || o.updatedAt}`;
      if (!map.has(key)) {
        map.set(key, {
          table: o.table,
          seat,
          label: displayTableLabel(o.table, seat),
          billedAt: o.billedAt || o.updatedAt,
          orders: []
        });
      }
      map.get(key).orders.push(o);
    }

    const sessions = [...map.values()].map((s) => {
      s.orders.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
      s.total = s.orders.reduce((sum, o) => sum + (Number(o.total) || 0), 0);
      const itemMap = new Map();
      for (const o of s.orders) {
        for (const it of o.items) {
          const prev = itemMap.get(it.itemId) || { name: it.name, nameTa: it.nameTa, qty: 0, lineTotal: 0 };
          prev.qty += it.qty;
          prev.lineTotal += it.lineTotal;
          itemMap.set(it.itemId, prev);
        }
      }
      s.combinedItems = [...itemMap.values()];
      return s;
    });

    sessions.sort((a, b) => new Date(b.billedAt) - new Date(a.billedAt));
    return sessions;
  }

  function renderClearedBills(sessions) {
    const cancelledOrders = orders.filter((o) => o.status === 'cancelled');

    if (sessions.length === 0 && cancelledOrders.length === 0) {
      els.tablesContainer.innerHTML = `
        <div class="empty-state" style="grid-column:1/-1;">
          <strong>No cleared bills yet today.</strong><br/>
          When you click <em>Mark Billed &amp; Clear Table</em>, that table's bill moves here until you flush the day.
        </div>
      `;
      return;
    }

    const billsHtml = sessions
      .map((s) => {
        const kots = s.orders.map((o) => o.kotNumber || o.orderCode).join(', ');
        const rows = s.combinedItems
          .map(
            (ci) => `
              <tr>
                <td>
                  <strong>${escapeHtml(ci.name)}</strong>
                  <div class="tamil" style="font-size:0.76rem;">${escapeHtml(ci.nameTa)}</div>
                </td>
                <td style="text-align:center;font-weight:900;white-space:nowrap;">×${ci.qty}</td>
                <td style="text-align:right;white-space:nowrap;">${formatCurrency(ci.lineTotal)}</td>
              </tr>
            `
          )
          .join('');

        return `
          <article class="table-group-card">
            <div class="table-group-head">
              <div>
                <div class="table-title-big">${escapeHtml(s.label)}</div>
                <div class="muted" style="font-size:0.78rem;">
                  Cleared ${formatTime(s.billedAt)} · ${escapeHtml(kots)}
                </div>
              </div>
              <span class="badge badge-neutral">✓ Billed &amp; Cleared</span>
            </div>
            <table class="order-items-table"><tbody>${rows}</tbody></table>
            <div class="order-total-row" style="padding-top:0.45rem;border-top:1px solid var(--border);">
              <span>Bill Total</span>
              <span>${formatCurrency(s.total)}</span>
            </div>
            <button class="btn btn-sm btn-block" style="margin-top:0.45rem;" data-action="reopen-bill" data-table="${s.table}" data-seat="${escapeHtml(s.seat)}" data-billed-at="${escapeHtml(s.billedAt)}">
              ↩ Reopen Bill
            </button>
          </article>
        `;
      })
      .join('');

    const cancelledHtml =
      cancelledOrders.length > 0
        ? `
          <article class="table-group-card" style="grid-column:1/-1;opacity:0.85;">
            <div class="table-group-head">
              <div>
                <strong>Cancelled Pending Orders (${cancelledOrders.length})</strong>
                <div class="muted" style="font-size:0.76rem;">Cancelled before KOT acceptance</div>
              </div>
              <span class="badge badge-off">Cancelled</span>
            </div>
            ${cancelledOrders
              .map(
                (o) => `
                  <div style="display:flex;justify-content:space-between;gap:0.5rem;font-size:0.84rem;padding:0.2rem 0;border-bottom:1px dashed var(--border);">
                    <span><strong>Table ${o.table}</strong> · ${escapeHtml(o.orderCode)} (${formatTime(o.updatedAt)}) — ${o.items.map((i) => `${i.qty}× ${escapeHtml(i.name)}`).join(', ')}</span>
                    <strong>${formatCurrency(o.total)}</strong>
                  </div>
                `
              )
              .join('')}
          </article>
        `
        : '';

    els.tablesContainer.innerHTML = billsHtml + cancelledHtml;
  }

  function render() {
    const groups = groupOrdersByTable();
    const clearedSessions = groupClearedBills();
    const pendingOrdersCount = orders.filter((o) => o.status === 'pending').length;
    const kitchenCount = orders.filter((o) => o.status === 'accepted').length;
    const servedCount = orders.filter((o) => o.status === 'served').length;
    const clearedTotal = clearedSessions.reduce((s, c) => s + c.total, 0);
    const billReqTables = Object.keys(billRequests);

    els.statTables.textContent = groups.length;
    els.statPending.textContent = pendingOrdersCount;
    els.statKitchen.textContent = kitchenCount;
    els.statServed.textContent = servedCount;
    els.statBills.textContent = billReqTables.length;
    els.statClearedSales.textContent = formatCurrency(clearedTotal);

    els.tcAll.textContent = groups.length;
    els.tcPending.textContent = groups.filter((g) => g.pendingCount > 0).length;
    els.tcBill.textContent = groups.filter((g) => !!g.billRequest).length;
    els.tcServed.textContent = groups.filter((g) => g.pendingCount === 0 && g.kitchenCount === 0 && g.servedCount > 0).length;
    els.tcCleared.textContent = clearedSessions.length;

    // Waiter call banner
    const hasWaiterCall = Boolean(waiterCall && waiterCall.active);
    if (hasWaiterCall) {
      els.waiterCallBanner.classList.remove('hidden');
      els.waiterCallBanner.innerHTML = `
        <div class="alert-banner kot" style="margin-bottom:0.45rem;">
          <span>🔔 WAITER CALLED — please check the tables (${formatTime(waiterCall.calledAt)})!</span>
          <button type="button" class="btn btn-sm" id="ack-waiter-btn" style="background:#fff;color:#991b1b;border:none;">
            ✓ Accept / Going
          </button>
        </div>
      `;
    } else {
      els.waiterCallBanner.classList.add('hidden');
      els.waiterCallBanner.innerHTML = '';
    }

    // Alert banners
    if (pendingOrdersCount > 0) {
      const tbls = groups.filter((g) => g.pendingCount > 0).map((g) => `Table ${g.table}`).join(', ');
      els.kotAlertText.textContent = `🔔 ${pendingOrdersCount} pending order(s) waiting (${tbls}) — Accept to send KOT!`;
      els.kotAlertBanner.classList.remove('hidden');
    } else {
      els.kotAlertBanner.classList.add('hidden');
    }

    if (billReqTables.length > 0) {
      const tbls = billReqTables.map((k) => {
        const req = billRequests[k];
        return req ? displayTableLabel(req.table, req.seat) : `Table ${k}`;
      }).join(', ');
      els.billAlertText.textContent = `🧾 BILL REQUESTED — ${tbls}! Prepare bill & clear table.`;
      els.billAlertBanner.classList.remove('hidden');
    } else {
      els.billAlertBanner.classList.add('hidden');
    }

    const totalAlerts = pendingOrdersCount + billReqTables.length + (hasWaiterCall ? 1 : 0);
    document.title = totalAlerts > 0 ? `(${totalAlerts}) Counter — Mami Tiffen Stall` : 'Mami Tiffen Stall — Counter & KOT';

    if (activeTab === 'cleared') {
      renderClearedBills(clearedSessions);
      return;
    }

    // Filter by tab
    let visible = groups;
    if (activeTab === 'pending') visible = groups.filter((g) => g.pendingCount > 0);
    else if (activeTab === 'bill') visible = groups.filter((g) => !!g.billRequest);
    else if (activeTab === 'served') visible = groups.filter((g) => g.pendingCount === 0 && g.kitchenCount === 0 && g.servedCount > 0);

    if (visible.length === 0) {
      els.tablesContainer.innerHTML = `
        <div class="empty-state" style="grid-column:1/-1;">
          <strong>No tables in this view right now.</strong><br/>
          New QR orders and Bill Requests will appear here automatically with strong sound alerts.
        </div>
      `;
      return;
    }

    els.tablesContainer.innerHTML = visible
      .map((g) => {
        let stateClass = 'state-served';
        const badges = [];
        if (g.billRequest) {
          stateClass = 'state-bill';
          badges.push(`<span class="badge badge-bill">🧾 BILL REQUESTED</span>`);
        }
        if (g.pendingCount > 0) {
          if (!g.billRequest) stateClass = 'state-pending';
          badges.push(`<span class="badge badge-pending">🔔 ${g.pendingCount} New Order</span>`);
        }
        if (!g.billRequest && g.pendingCount === 0) {
          if (g.kitchenCount > 0) {
            stateClass = 'state-kitchen';
            badges.push(`<span class="badge badge-accepted">🍳 In Kitchen</span>`);
          } else {
            badges.push(`<span class="badge badge-served">All Served</span>`);
          }
        }
        const statusBadge = `<div style="display:flex;flex-direction:column;align-items:flex-end;gap:0.25rem;">${badges.join('')}</div>`;

        const roundsHtml = g.orders
          .map((o) => {
            const isPending = o.status === 'pending';
            const isKitchen = o.status === 'accepted';
            const itemRows = o.items
              .map(
                (i) => `
                  <tr>
                    <td>
                      <strong>${escapeHtml(i.name)}</strong>
                      <div class="tamil" style="font-size:0.76rem;">${escapeHtml(i.nameTa)}</div>
                    </td>
                    <td style="text-align:center;font-weight:900;white-space:nowrap;">×${i.qty}</td>
                    <td style="text-align:right;white-space:nowrap;">${formatCurrency(i.lineTotal)}</td>
                  </tr>
                `
              )
              .join('');

            let actionHtml = '';
            if (isPending) {
              actionHtml = `
                <div style="display:flex;gap:0.4rem;margin-top:0.45rem;">
                  <button class="btn btn-primary btn-sm" style="flex:1;" data-action="accept" data-id="${escapeHtml(o.id)}">✓ Accept KOT</button>
                  <button class="btn btn-sm" data-action="edit" data-id="${escapeHtml(o.id)}">Edit</button>
                  <button class="btn btn-danger btn-sm" data-action="cancel" data-id="${escapeHtml(o.id)}">Cancel</button>
                </div>
              `;
            } else if (isKitchen) {
              actionHtml = `
                <div style="display:flex;gap:0.4rem;margin-top:0.45rem;">
                  <button class="btn btn-success btn-sm" style="flex:1;" data-action="serve" data-id="${escapeHtml(o.id)}">✓ Mark as Served</button>
                  ${!g.billRequest ? `<button class="btn btn-sm" data-action="edit" data-id="${escapeHtml(o.id)}">Edit</button>` : ''}
                  ${!g.billRequest ? `<button class="btn btn-danger btn-sm" data-action="cancel" data-id="${escapeHtml(o.id)}">Cancel</button>` : ''}
                </div>
              `;
            } else if (!g.billRequest) {
              actionHtml = `
                <div style="display:flex;gap:0.4rem;margin-top:0.45rem;">
                  <button class="btn btn-sm btn-block" data-action="edit" data-id="${escapeHtml(o.id)}">✏️ Edit KOT</button>
                </div>
              `;
            }

            return `
              <div class="kot-round ${o.status}">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:0.4rem;flex-wrap:wrap;">
                  <div>
                    <strong>${o.kotNumber ? escapeHtml(o.kotNumber) : escapeHtml(o.orderCode)}</strong>
                    ${o.source === 'waiter' ? `<span class="source-tag">${escapeHtml(o.waiterName || 'Waiter')}</span>` : ''}
                    ${o.editCount > 0 && isPending ? `<span class="badge badge-pending">Edited ×${o.editCount}</span>` : ''}
                    <span class="muted" style="font-size:0.75rem;"> · ${formatTime(o.createdAt)}</span>
                  </div>
                  <span class="badge ${isPending ? 'badge-pending' : isKitchen ? 'badge-accepted' : 'badge-served'}">
                    ${isPending ? 'Pending' : isKitchen ? 'Preparing' : '✓ Served'}
                  </span>
                </div>
                <table class="order-items-table"><tbody>${itemRows}</tbody></table>
                ${o.note ? `<div style="font-size:0.78rem;margin-top:0.25rem;font-style:italic;"><strong>Note:</strong> ${escapeHtml(o.note)}</div>` : ''}
                ${actionHtml}
              </div>
            `;
          })
          .join('');

        const combinedHtml =
          g.combinedItems.length > 0
            ? `
              <div class="table-combined-summary">
                <div style="font-weight:800;font-size:0.78rem;color:var(--text-muted);text-transform:uppercase;margin-bottom:0.25rem;">
                  Combined Confirmed Items (for Billing Machine)
                </div>
                ${g.combinedItems
                  .map(
                    (ci) => `
                      <div style="display:flex;justify-content:space-between;gap:0.4rem;padding:0.1rem 0;">
                        <span><strong>${ci.qty} ×</strong> ${escapeHtml(ci.name)}</span>
                        <span>${formatCurrency(ci.lineTotal)}</span>
                      </div>
                    `
                  )
                  .join('')}
                <div class="order-total-row" style="margin-top:0.35rem;padding-top:0.3rem;border-top:1px dashed rgba(0,0,0,0.2);">
                  <span>Bill Total</span>
                  <span>${formatCurrency(g.confirmedTotal)}</span>
                </div>
              </div>
            `
            : '';

        const clearDisabled = g.confirmedTotal === 0 || g.pendingCount > 0;
        const clearBtn =
          g.confirmedTotal > 0
            ? `<button class="btn btn-purple btn-block" data-action="clear-table" data-table="${g.table}" data-seat="${escapeHtml(g.seat)}" ${clearDisabled ? 'disabled title="Accept or cancel pending order first"' : ''}>
                 ✅ Mark Billed &amp; Clear ${escapeHtml(g.label)}
               </button>`
            : '';

        return `
          <article class="table-group-card ${stateClass}">
            <div class="table-group-head">
              <div>
                <div class="table-title-big">${escapeHtml(g.label)}</div>
                <div class="muted" style="font-size:0.78rem;">${g.orders.length} KOT${g.orders.length > 1 ? 's' : ''} · Total ${formatCurrency(g.grandTotal)}</div>
              </div>
              ${statusBadge}
            </div>
            ${roundsHtml}
            ${combinedHtml}
            ${clearBtn}
          </article>
        `;
      })
      .join('');
  }

  function setTab(tab) {
    activeTab = tab;
    for (const btn of els.counterTabs.querySelectorAll('.tab-btn')) {
      btn.classList.toggle('active', btn.dataset.tab === tab);
    }
    render();
  }

  async function loadAll() {
    const [ordersRes, billRes, waiterRes] = await Promise.all([
      api('/api/orders'),
      api('/api/bill-requests'),
      api('/api/waiter-call')
    ]);
    orders = ordersRes;
    billRequests = billRes || {};
    waiterCall = waiterRes && waiterRes.active ? waiterRes : null;
    render();
  }

  els.waiterCallBanner.addEventListener('click', async (e) => {
    const btn = e.target.closest('#ack-waiter-btn');
    if (!btn) return;
    btn.disabled = true;
    try {
      await api('/api/ack-waiter', { method: 'POST' });
      waiterCall = null;
      toast('Waiter call accepted!', 'success', 2500);
      render();
    } catch (err) {
      toast(err.message, 'error');
      btn.disabled = false;
    }
  });

  // Events
  els.counterTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-tab]');
    if (!btn) return;
    setTab(btn.dataset.tab);
  });
  els.jumpPendingBtn.addEventListener('click', () => setTab('pending'));
  els.jumpBillBtn.addEventListener('click', () => setTab('bill'));
  els.refreshBtn.addEventListener('click', () => loadAll().catch((e) => toast(e.message, 'error')));

  els.soundToggleBtn.addEventListener('click', () => {
    prefs.enabled = !prefs.enabled;
    savePrefs();
    syncPrefsUi();
    updateRepeatTimer();
    if (prefs.enabled) playSoftUpdate();
  });

  if (els.soundSettingsToggle && els.soundSettingsPanel) {
    els.soundSettingsToggle.addEventListener('click', () => {
      const willOpen = els.soundSettingsPanel.classList.contains('hidden');
      els.soundSettingsPanel.classList.toggle('hidden', !willOpen);
      els.soundSettingsToggle.textContent = willOpen ? '⚙️ Alert Sounds ▾' : '⚙️ Alert Sounds ▸';
    });
  }

  els.kotSoundSelect.addEventListener('change', (e) => {
    prefs.kotSound = e.target.value;
    savePrefs();
    playKotSound(true);
  });
  els.billSoundSelect.addEventListener('change', (e) => {
    prefs.billSound = e.target.value;
    savePrefs();
    playBillSound(true);
  });
  els.volumeSlider.addEventListener('input', (e) => {
    prefs.volume = Number(e.target.value);
    els.volumeLabel.textContent = `${prefs.volume}%`;
    savePrefs();
  });
  els.repeatAlertChk.addEventListener('change', (e) => {
    prefs.repeat = e.target.checked;
    savePrefs();
    updateRepeatTimer();
  });
  els.testKotSoundBtn.addEventListener('click', () => {
    playKotSound(true);
    toast('Played KOT Alert Sound', 'warning');
  });
  els.testBillSoundBtn.addEventListener('click', () => {
    playBillSound(true);
    toast('Played Bill Request Sound', 'bill');
  });

  els.flushDayBtn.addEventListener('click', async () => {
    if (!confirm("Flush ALL today's orders and reset KOT counter to KOT-001?\n(Your menu and table settings will be kept safely.)")) return;
    try {
      await api('/api/day/flush', { method: 'POST' });
      toast("Day flushed! Ready for a fresh day (KOT-001).", 'success', 4000);
      await loadAll();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  function renderEditKotModal() {
    const list = [...editDraft.values()];
    const total = list.reduce((s, it) => s + it.price * it.qty, 0);
    if (list.length === 0) {
      els.editKotItems.innerHTML = `<div class="empty-state" style="padding:1rem;">No items left. Add at least one item or cancel this KOT.</div>`;
    } else {
      els.editKotItems.innerHTML = list
        .map(
          (it) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:0.55rem;padding:0.45rem 0;border-bottom:1px dashed var(--border);">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:800;font-size:0.9rem;">${escapeHtml(it.name)}</div>
                <div class="tamil" style="font-size:0.78rem;">${escapeHtml(it.nameTa)}</div>
              </div>
              <div class="stepper" style="min-width:80px;height:30px;">
                <button type="button" style="height:30px;" data-ek-action="dec" data-id="${escapeHtml(it.itemId)}">−</button>
                <span style="font-size:0.84rem;">${it.qty}</span>
                <button type="button" style="height:30px;" data-ek-action="inc" data-id="${escapeHtml(it.itemId)}">+</button>
              </div>
              <div style="font-weight:800;min-width:54px;text-align:right;font-size:0.88rem;">${formatCurrency(it.price * it.qty)}</div>
            </div>
          `
        )
        .join('');
    }
    els.editKotTotal.textContent = formatCurrency(total);
    els.saveEditKotBtn.disabled = list.length === 0;
  }

  async function openEditKotModal(orderId) {
    const order = orders.find((o) => o.id === orderId);
    if (!order) return;
    if (menuItems.length === 0) {
      try {
        menuItems = await api('/api/menu');
      } catch {}
    }
    editingOrder = order;
    editDraft = new Map();
    for (const it of order.items) {
      editDraft.set(it.itemId, {
        itemId: it.itemId,
        name: it.name,
        nameTa: it.nameTa,
        price: it.price,
        qty: it.qty
      });
    }
    els.editKotTitle.textContent = `Edit ${order.kotNumber || order.orderCode}`;
    els.editKotSub.textContent = displayTableLabel(order.table, order.seat);
    els.editKotNote.value = order.note || '';
    els.editKotAddSelect.innerHTML = menuItems
      .filter((m) => m.available)
      .map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)} — ${formatCurrency(m.price)}</option>`)
      .join('');
    renderEditKotModal();
    els.editKotModal.classList.remove('hidden');
  }

  function closeEditKotModal() {
    editingOrder = null;
    editDraft.clear();
    els.editKotModal.classList.add('hidden');
  }

  els.closeEditKotBtn.addEventListener('click', closeEditKotModal);
  els.cancelEditKotBtn.addEventListener('click', closeEditKotModal);
  els.editKotModal.addEventListener('click', (e) => {
    if (e.target === els.editKotModal) closeEditKotModal();
    const btn = e.target.closest('button[data-ek-action]');
    if (!btn) return;
    const entry = editDraft.get(btn.dataset.id);
    if (!entry) return;
    if (btn.dataset.ekAction === 'inc') {
      entry.qty = Math.min(99, entry.qty + 1);
    } else {
      entry.qty -= 1;
      if (entry.qty <= 0) editDraft.delete(entry.itemId);
    }
    renderEditKotModal();
  });
  els.editKotAddBtn.addEventListener('click', () => {
    const id = els.editKotAddSelect.value;
    const m = menuItems.find((x) => x.id === id);
    if (!m) return;
    const existing = editDraft.get(id);
    if (existing) existing.qty = Math.min(99, existing.qty + 1);
    else editDraft.set(id, { itemId: m.id, name: m.name, nameTa: m.nameTa, price: m.price, qty: 1 });
    renderEditKotModal();
  });
  els.saveEditKotBtn.addEventListener('click', async () => {
    if (!editingOrder || editDraft.size === 0) return;
    els.saveEditKotBtn.disabled = true;
    try {
      const updated = await api(`/api/orders/${encodeURIComponent(editingOrder.id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          items: [...editDraft.values()].map((i) => ({ itemId: i.itemId, qty: i.qty })),
          note: els.editKotNote.value.trim()
        })
      });
      toast(`${updated.kotNumber || updated.orderCode} updated!`, 'success');
      closeEditKotModal();
      await loadAll();
    } catch (err) {
      toast(err.message, 'error', 4200);
    } finally {
      els.saveEditKotBtn.disabled = false;
    }
  });

  els.tablesContainer.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const { action, id, table, seat } = btn.dataset;
    if (action === 'edit') return openEditKotModal(id);

    btn.disabled = true;
    try {
      if (action === 'accept') {
        const res = await api(`/api/orders/${encodeURIComponent(id)}/accept`, { method: 'POST' });
        toast(`${res.kotNumber} accepted for ${displayTableLabel(res.table, res.seat)} (locked)!`, 'success');
      } else if (action === 'serve') {
        const res = await api(`/api/orders/${encodeURIComponent(id)}/serve`, { method: 'POST' });
        toast(`${res.kotNumber} marked Served (still visible until billed).`, 'success');
      } else if (action === 'cancel') {
        if (!confirm('Cancel this pending order?')) {
          btn.disabled = false;
          return;
        }
        await api(`/api/orders/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
        toast('Pending order cancelled.', 'warning');
      } else if (action === 'clear-table') {
        const label = displayTableLabel(Number(table), seat || '');
        if (!confirm(`Confirm ${label} is billed on your billing machine and clear it for the next guests?`)) {
          btn.disabled = false;
          return;
        }
        await api(`/api/tables/${table}/bill-clear`, { method: 'POST', body: JSON.stringify({ seat: seat || '' }) });
        toast(`${label} billed & cleared!`, 'success');
      } else if (action === 'reopen-bill') {
        const label = displayTableLabel(Number(table), seat || '');
        if (!confirm(`Reopen this cleared bill for ${label}? It will move back to Active Tables as unbilled.`)) {
          btn.disabled = false;
          return;
        }
        await api(`/api/tables/${table}/reopen-bill`, {
          method: 'POST',
          body: JSON.stringify({ seat: seat || '', billedAt: btn.dataset.billedAt || '' })
        });
        toast(`${label} bill reopened! Moved back to Active Tables.`, 'success');
      }
      await loadAll();
    } catch (err) {
      toast(err.message, 'error');
      await loadAll();
    } finally {
      btn.disabled = false;
    }
  });

  // Init (PIN-gated)
  syncPrefsUi();
  updateRepeatTimer();

  App.ensurePinGate('Counter & KOT View').then(() => {
    Promise.all([
      api('/api/info').then((info) => {
        if (info.settings && info.settings.restaurantName) {
          els.restaurantName.textContent = info.settings.restaurantName;
        }
      }),
      loadAll()
    ]).catch((err) => toast(err.message, 'error'));
  });

  connectEvents(
    {
      settings_updated: (s) => {
        if (s && s.restaurantName) els.restaurantName.textContent = s.restaurantName;
      },
      order_created: (o) => {
        playKotSound();
        toast(`🔔 NEW ORDER — ${displayTableLabel(o.table, o.seat)} (${o.orderCode})!`, 'warning', 5000);
        loadAll();
      },
      order_updated: (o) => {
        playSoftUpdate();
        toast(`✏️ ${displayTableLabel(o.table, o.seat)} edited ${o.orderCode}.`, 'info', 4000);
        loadAll();
      },
      order_accepted: (o) => {
        if (o && o.source === 'waiter') {
          playKotSound();
          toast(`🔔 NEW KOT — ${displayTableLabel(o.table, o.seat)} (${o.kotNumber})!`, 'warning', 5000);
        }
        loadAll();
      },
      order_served: () => loadAll(),
      order_cancelled: (o) => {
        if (o && o.kotNumber) {
          playSoftUpdate();
          toast(`❌ ${o.kotNumber} cancelled (${displayTableLabel(o.table, o.seat)})`, 'warning', 5000);
        }
        loadAll();
      },
      bill_requested: (b) => {
        playBillSound();
        toast(`🧾 BILL REQUESTED — ${displayTableLabel(b.table, b.seat)} (${formatCurrency(b.total)})!`, 'bill', 6000);
        loadAll();
      },
      bill_revoked: (b) => {
        toast(`↩ Bill request revoked — ${displayTableLabel(b.table, b.seat)}.`, 'warning', 4500);
        loadAll();
      },
      bill_reopened: (b) => {
        toast(`↩ Cleared bill reopened — ${displayTableLabel(b.table, b.seat)}.`, 'info', 4000);
        loadAll();
      },
      table_cleared: () => loadAll(),
      day_flushed: () => { waiterCall = null; loadAll(); },
      waiter_called: (c) => {
        waiterCall = c && c.active ? c : { active: true, calledAt: new Date().toISOString() };
        playKotSound();
        toast('🔔 WAITER CALLED — please check the tables!', 'error', 6000);
        render();
      },
      waiter_acked: () => {
        waiterCall = null;
        render();
      }
    },
    (connected) => els.liveDot.classList.toggle('offline', !connected)
  );
})();
