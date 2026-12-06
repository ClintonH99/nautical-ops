// Local Chrome rehearsal. Every request is intercepted; Paddle and its payment events are simulated.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { default: puppeteer } = await import(pathToFileURL(require.resolve('puppeteer-core')));
const origin = 'https://rehearsal.invalid';
const transaction = 'txn_' + '1'.repeat(26);
const sdk = `
  let settings;
  window.Paddle = {
    Environment: { set() {} },
    Initialize(options) { settings = options; },
    Checkout: {
      open() {
        const frame = document.createElement('iframe');
        frame.id = 'simulated-payment-form';
        document.querySelector('.checkout-container').appendChild(frame);
      },
      close() {
        sessionStorage.setItem('closed', 'yes');
        document.querySelector('#simulated-payment-form')?.remove();
        settings?.eventCallback({name: 'checkout.closed', data: {}});
      },
    },
  };
  window.simulateEvent = (name, status) => settings.eventCallback({
    name, data: { transaction_id: '${transaction}', status }
  });`;
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_EXECUTABLE,
  pipe: true, headless: true,
  args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
});
try {
  const page = await browser.newPage();
  let mode = 'paid', sdkLoads = 0;
  const assets = new Set(['/pricing.html', '/checkout.html', '/access-mode.js', '/access-mode.css', '/paddle-checkout.js']);
  await page.setRequestInterception(true);
  page.on('request', async request => {
    const url = new URL(request.url());
    if (url.href === 'https://cdn.paddle.com/paddle/v2/paddle.js') {
      sdkLoads++;
      return request.respond({ contentType: 'application/javascript', body: sdk });
    }
    if (url.origin !== origin) return request.abort();
    const path = url.pathname;
    if (path === '/api/access-mode') return request.respond({ contentType: 'application/json', body: JSON.stringify({ mode }) });
    if (path === '/app') return request.respond({ contentType: 'text/html', body: '<title>Test app</title>' });
    if (path === '/paddle-checkout-config.js') return request.respond({
      contentType: 'application/javascript',
      body: 'window.NAUTICAL_PADDLE = { enabled: true, environment: "sandbox", token: "test_local" };',
    });
    if (!assets.has(path)) return request.abort();
    const contentType = path.endsWith('.css') ? 'text/css' : path.endsWith('.html') ? 'text/html' : 'application/javascript';
    return request.respond({ contentType, body: await readFile(new URL('../yachy-app/public' + path, import.meta.url)) });
  });
  const returned = () => page.waitForFunction(() => location.pathname === '/app', { timeout: 25000 });
  const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.goto(origin + '/pricing.html');
  await page.waitForSelector('[data-paid]', { visible: true });
  mode = 'free';
  await returned(); // Real 10-second timer, with no focus change, reload or user input.
  for (const stage of ['open', 'payment-initiated', 'completed']) {
    mode = 'paid';
    await page.goto(origin + '/checkout.html?transaction=' + transaction);
    await page.waitForSelector('#simulated-payment-form');
    await page.evaluate(() => sessionStorage.removeItem('closed'));
    if (stage !== 'open') await page.evaluate(() => window.simulateEvent('checkout.payment.initiated', 'ready'));
    if (stage === 'completed') {
      await page.evaluate(() => window.simulateEvent('checkout.completed', 'completed'));
      await page.waitForSelector('#success-panel', { visible: true });
    }
    mode = 'free';
    if (stage !== 'open') await focus();
    await returned();
    assert.equal(await page.evaluate(() => sessionStorage.getItem('closed')), 'yes');
    console.log('Free switch closed simulated checkout and returned to app:', stage);
  }
  assert.equal(sdkLoads, 3);
  mode = 'paid';
  await page.goto(origin + '/pricing.html');
  await page.waitForSelector('[data-paid]', { visible: true });
  console.log('Open pricing updated without a refresh. Restoring Paid Mode made pricing available again.');
} finally {
  await browser.close();
}
