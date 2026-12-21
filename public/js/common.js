window.App = (function () {
  const PIN_STORAGE_KEY = 'mami_counter_pin_v1';

  function getStoredPin() {
    try {
      return sessionStorage.getItem(PIN_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  }

  function setStoredPin(pin) {
    try {
      if (pin) sessionStorage.setItem(PIN_STORAGE_KEY, pin);
      else sessionStorage.removeItem(PIN_STORAGE_KEY);
    } catch {}
  }

  function formatCurrency(amount) {
    const n = Number(amount) || 0;
    return '₹' + (Number.isInteger(n) ? n : n.toFixed(2));
  }

  function formatTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function formatDateTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return d.toLocaleString([], {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  async function api(url, options = {}) {
    const pin = getStoredPin();
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (pin) headers['X-Counter-Pin'] = pin;

    const res = await fetch(url, {
      ...options,
      headers
    });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();
    if (!res.ok) {
      const msg = (data && data.error) || `Request failed (${res.status})`;
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function ensurePinGate(pageLabel = 'Counter / Admin') {
    let info;
    try {
      info = await api('/api/info');
    } catch {
      return true;
    }
    if (!info.settings || !info.settings.pinEnabled) {
      return true;
    }

    const existing = getStoredPin();
    if (existing) {
      try {
        await api('/api/auth/verify', { method: 'POST', body: JSON.stringify({ pin: existing }) });
        return true;
      } catch {
        setStoredPin('');
      }
    }

    return new Promise((resolve) => {
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop centered';
      backdrop.style.zIndex = '500';
      backdrop.innerHTML = `
        <div class="modal" style="max-width:340px;text-align:center;">
          <div style="font-size:2rem;margin-bottom:0.35rem;">🔒</div>
          <h2 class="card-title" style="margin:0 0 0.25rem;">Enter Counter PIN</h2>
          <p class="muted" style="font-size:0.84rem;margin:0 0 1rem;">Protected access for ${escapeHtml(pageLabel)}</p>
          <form id="pin-gate-form" style="display:flex;flex-direction:column;gap:0.75rem;">
            <input
              type="password"
              inputmode="numeric"
              maxlength="6"
              id="pin-gate-input"
              class="input"
              placeholder="••••"
              autocomplete="off"
              style="text-align:center;font-size:1.5rem;letter-spacing:0.4em;font-weight:800;"
              required
            />
            <div id="pin-gate-error" style="color:var(--red);font-size:0.82rem;font-weight:700;min-height:1.1rem;"></div>
            <button type="submit" class="btn btn-primary btn-block" id="pin-gate-submit">Unlock</button>
          </form>
          <p class="muted" style="font-size:0.74rem;margin:0.85rem 0 0;">Default PIN: <strong>1234</strong> (change in Admin → Stall Settings)</p>
        </div>
      `;
      document.body.appendChild(backdrop);

      const input = backdrop.querySelector('#pin-gate-input');
      const errEl = backdrop.querySelector('#pin-gate-error');
      const btn = backdrop.querySelector('#pin-gate-submit');
      setTimeout(() => input.focus(), 50);

      backdrop.querySelector('#pin-gate-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const pin = input.value.trim();
        errEl.textContent = '';
        btn.disabled = true;
        try {
          await api('/api/auth/verify', { method: 'POST', body: JSON.stringify({ pin }) });
          setStoredPin(pin);
          backdrop.remove();
          resolve(true);
        } catch (err) {
          errEl.textContent = err.message || 'Wrong PIN';
          input.select();
        } finally {
          btn.disabled = false;
        }
      });
    });
  }

  function toast(message, type = 'info', duration = 3200) {
    let container = document.querySelector('.toast-container');
    if (!container) {
      container = document.createElement('div');
      container.className = 'toast-container';
      document.body.appendChild(container);
    }
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, duration);
  }

  function connectEvents(handlers = {}, onStatus = null) {
    const source = new EventSource('/api/events');
    source.onopen = () => onStatus && onStatus(true);
    source.onerror = () => onStatus && onStatus(false);

    for (const [eventName, fn] of Object.entries(handlers)) {
      source.addEventListener(eventName, (ev) => {
        try {
          const payload = JSON.parse(ev.data);
          fn(payload);
        } catch (err) {
          console.error('SSE parse error for', eventName, err);
        }
      });
    }
    return source;
  }

  return {
    formatCurrency,
    formatTime,
    formatDateTime,
    escapeHtml,
    api,
    toast,
    connectEvents,
    getStoredPin,
    setStoredPin,
    ensurePinGate
  };
})();
