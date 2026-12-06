(() => {
  const page = document.body.dataset.commercialPage;
  const root = document.documentElement;
  let checkoutScriptsRequested = false;
  let leaving = false;
  let request;

  function applyMode(mode) {
    if (leaving) return;
    const previous = root.dataset.accessMode;
    root.dataset.accessMode = mode;
    if (page && mode === 'free') {
      leaving = true;
      try {
        if (page === 'checkout') window.Paddle?.Checkout?.close();
      } catch {
        // Leaving the document also removes the frame if the SDK is still starting.
      } finally {
        location.replace('/app');
      }
      return;
    }
    if (mode !== 'paid') return;
    if (page) document.title = page === 'checkout' ? 'Set up billing details — Nautical Ops' : 'Pricing — Nautical Ops';
    if (page === 'checkout' && !checkoutScriptsRequested) {
      checkoutScriptsRequested = true;
      for (const src of ['/paddle-checkout-config.js', '/paddle-checkout.js']) {
        const script = document.createElement('script');
        script.src = src;
        script.async = false;
        document.head.appendChild(script);
      }
    }
    if (previous !== 'paid') document.dispatchEvent(new Event('nautical-paid'));
  }

  async function check() {
    if (leaving || request) return;
    const current = new AbortController();
    request = current;
    const timeout = setTimeout(() => current.abort(), 8000);
    let mode = 'unknown';
    try {
      const response = await fetch('/api/access-mode', {
        cache: 'no-store', credentials: 'omit', signal: current.signal,
      });
      if (response.ok) {
        const data = await response.json();
        if (data.mode === 'paid' || data.mode === 'free') mode = data.mode;
      }
    } catch {
      // Hide payment controls until the next successful check.
    } finally {
      clearTimeout(timeout);
      if (request === current) {
        request = undefined;
        applyMode(mode);
      }
    }
  }

  function invalidate() {
    request?.abort();
    request = undefined;
    applyMode('unknown');
  }
  const checkVisible = () => { if (!document.hidden) void check(); };
  setInterval(checkVisible, page ? 10000 : 60000);
  document.addEventListener('visibilitychange', checkVisible);
  window.addEventListener('focus', checkVisible);
  window.addEventListener('online', checkVisible);
  window.addEventListener('offline', invalidate);
  window.addEventListener('pagehide', event => { if (event.persisted) invalidate(); });
  window.addEventListener('pageshow', event => { if (event.persisted) void check(); });
  return check();
})();
