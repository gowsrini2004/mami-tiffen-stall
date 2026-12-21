window.App = (function () {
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
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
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
    connectEvents
  };
})();
