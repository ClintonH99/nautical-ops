(async () => {
  const page = document.body.dataset.commercialPage;
  try {
    const response = await fetch('/api/access-mode', { cache: 'no-store', credentials: 'omit' });
    if (!response.ok) return;
    const { mode } = await response.json();
    if (mode !== 'free' && mode !== 'paid') return;
    if (page && mode === 'free') {
      location.replace('/app');
      return;
    }
    document.documentElement.dataset.accessMode = mode;
    if (page) document.title = page === 'checkout' ? 'Set up billing details — Nautical Ops' : 'Pricing — Nautical Ops';
    if (page === 'checkout' && mode === 'paid') {
      // Maintain execution order. Neither checkout script runs before confirmation.
      for (const src of ['/paddle-checkout-config.js', '/paddle-checkout.js']) {
        const script = document.createElement('script');
        script.src = src;
        script.async = false;
        document.head.appendChild(script);
      }
    }
  } catch {
    // Keep normal navigation and the return link available on a network error.
  }
})();
