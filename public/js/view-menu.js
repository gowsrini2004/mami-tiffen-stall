(function () {
  const { formatCurrency, formatTime, escapeHtml, api, toast, connectEvents } = App;

  const params = new URLSearchParams(window.location.search);
  const tableParam = Number(params.get('table'));
  const tableNumber = Number.isInteger(tableParam) && tableParam >= 1 ? tableParam : 1;

  let menuItems = [];
  let categoryOrder = [];
  let selectedCategory = 'All';
  let searchQuery = '';
  let activeCall = null;
  let ackMessageTimer = null;

  const els = {
    restaurantName: document.getElementById('restaurant-name'),
    liveDot: document.getElementById('live-dot'),
    tableBadge: document.getElementById('table-badge'),
    ringCard: document.getElementById('ring-card'),
    ringBtn: document.getElementById('ring-waiter-btn'),
    ringStatus: document.getElementById('ring-status'),
    menuSearch: document.getElementById('menu-search'),
    categoryTabs: document.getElementById('category-tabs'),
    tabsPrevBtn: document.getElementById('tabs-prev-btn'),
    tabsNextBtn: document.getElementById('tabs-next-btn'),
    menuContainer: document.getElementById('menu-container')
  };

  els.tableBadge.textContent = `Table ${tableNumber}`;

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

  function renderRingState(justAcked = false) {
    if (ackMessageTimer) {
      clearTimeout(ackMessageTimer);
      ackMessageTimer = null;
    }

    if (activeCall) {
      els.ringCard.style.borderColor = '#dc2626';
      els.ringCard.style.background = '#fef2f2';
      els.ringBtn.textContent = '🔔 Waiter Alerted — Ring Again';
      els.ringBtn.className = 'btn btn-danger btn-block';
      els.ringBtn.style.padding = '0.9rem 1rem';
      els.ringBtn.style.fontSize = '1.02rem';
      els.ringStatus.innerHTML = `<strong style="color:var(--red);">Calling waiter to Table ${tableNumber} (${formatTime(activeCall.calledAt)})...</strong> Please wait, staff is on the way!`;
    } else if (justAcked) {
      els.ringCard.style.borderColor = '#86efac';
      els.ringCard.style.background = '#f0fdf4';
      els.ringBtn.textContent = '✅ Waiter is on the way!';
      els.ringBtn.className = 'btn btn-success btn-block';
      els.ringBtn.style.padding = '0.9rem 1rem';
      els.ringBtn.style.fontSize = '1.02rem';
      els.ringStatus.innerHTML = `<strong style="color:var(--green-dark);">Your request was accepted!</strong> Tap anytime if you need help again.`;
      ackMessageTimer = setTimeout(() => renderRingState(false), 12000);
    } else {
      els.ringCard.style.borderColor = '#fecdd3';
      els.ringCard.style.background = '#ffffff';
      els.ringBtn.textContent = '🔔 Ring Waiter';
      els.ringBtn.className = 'btn btn-primary btn-block';
      els.ringBtn.style.padding = '0.9rem 1rem';
      els.ringBtn.style.fontSize = '1.05rem';
      els.ringStatus.innerHTML = `Tap to call a waiter to <strong>Table ${tableNumber}</strong>`;
    }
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
      els.menuContainer.innerHTML = `
        <div class="empty-state" style="margin-top:0.75rem;">
          <strong>Menu is being updated.</strong><br/>
          Please tap <em>Ring Waiter</em> above for assistance.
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
        const isOff = !item.available;
        html += `
          <div class="swiggy-item ${isOff ? 'unavailable' : ''}">
            <div class="swiggy-item-left">
              <div class="swiggy-name"><span class="veg-dot"></span>${escapeHtml(item.name)}</div>
              <div class="swiggy-tamil tamil">${escapeHtml(item.nameTa)}</div>
            </div>
            <div style="text-align:right;flex-shrink:0;">
              <div class="swiggy-price" style="margin:0;">${formatCurrency(item.price)}</div>
              ${isOff ? `<span class="badge badge-off" style="margin-top:0.2rem;">Sold Out</span>` : ''}
            </div>
          </div>
        `;
      }
      html += `</div>`;
    }
    els.menuContainer.innerHTML = html;
  }

  async function ringWaiter() {
    els.ringBtn.disabled = true;
    try {
      activeCall = await api(`/api/tables/${tableNumber}/ring-waiter`, { method: 'POST' });
      renderRingState(false);
      toast(`Waiter alerted for Table ${tableNumber}!`, 'success', 3500);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      els.ringBtn.disabled = false;
    }
  }

  async function loadMenu() {
    menuItems = await api('/api/menu');
    renderCategoryTabs();
    renderMenu();
  }

  // Events
  els.ringBtn.addEventListener('click', ringWaiter);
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

  // Init
  Promise.all([
    api('/api/info').then((info) => {
      if (info.settings) {
        if (info.settings.restaurantName) {
          els.restaurantName.textContent = info.settings.restaurantName;
          document.title = `Table ${tableNumber} Menu — ${info.settings.restaurantName}`;
        }
        if (Array.isArray(info.settings.categoryOrder)) categoryOrder = info.settings.categoryOrder;
      }
      if (info.waiterCalls && info.waiterCalls[String(tableNumber)]) {
        activeCall = info.waiterCalls[String(tableNumber)];
      }
      renderRingState(false);
    }),
    loadMenu()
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
      waiter_called: (c) => {
        if (c && c.table === tableNumber) {
          activeCall = c;
          renderRingState(false);
        }
      },
      waiter_acked: (a) => {
        if (a && a.table === tableNumber) {
          activeCall = null;
          renderRingState(true);
          toast('Waiter is on the way to your table!', 'success', 4500);
        }
      },
      day_flushed: () => {
        activeCall = null;
        renderRingState(false);
      }
    },
    (connected) => els.liveDot.classList.toggle('offline', !connected)
  );
})();
