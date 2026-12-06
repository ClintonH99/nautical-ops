// Local rehearsal of old-client requests. No credentials, network or hosted database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPaddleCheckoutHandler } from '../yachy-app/supabase/functions/_shared/paddleCheckout.mjs';
import { createPaddleTrialHandler } from '../yachy-app/supabase/functions/_shared/paddleTrial.mjs';
import { createPaddleTrialPaymentHandler } from '../yachy-app/supabase/functions/_shared/paddleTrialPayment.mjs';
import { createPaddleManagementHandler } from '../yachy-app/supabase/functions/_shared/paddleManagement.mjs';
import { createPaddleRecoveryHandler } from '../yachy-app/supabase/functions/_shared/paddleRecovery.mjs';
import { createPaddleReactivationHandler } from '../yachy-app/supabase/functions/_shared/paddleReactivation.mjs';

const prices = Object.fromEntries(['1_5','6_10','11_15','16_25','26_40','40_plus'].map(
  (tier, i) => [tier, Object.fromEntries(['monthly','3_months','6_months','12_months'].map(
    (period, j) => [period, 'pri_' + String(i * 4 + j).padStart(26, '0')]))]));
const paths = [
  ['legacy checkout', createPaddleCheckoutHandler],
  ['new trial', createPaddleTrialHandler],
  ['save a trial card or promo code', createPaddleTrialPaymentHandler],
  ['update billing details', createPaddleManagementHandler, 'payment_method'],
  ['undo a scheduled cancellation', createPaddleManagementHandler, 'keep_subscription'],
  ['collect an overdue payment', createPaddleRecoveryHandler],
  ['start another subscription', createPaddleReactivationHandler],
];

for (const [name, make, action] of paths) {
  test(name + ' follows the server checkout switch independently of the client', async () => {
    const env = {
      PADDLE_ENV: 'live', PADDLE_LIVE_BILLING_ENABLED: 'true',
      PADDLE_LIVE_WEBHOOK_PROCESSING_ENABLED: 'true', PADDLE_SUBSCRIPTION_MANAGEMENT_ENABLED: 'true',
      PADDLE_LIVE_API_KEY: 'synthetic', PADDLE_LIVE_PRICE_IDS: JSON.stringify(prices),
      PADDLE_CHECKOUT_URL: 'https://local.invalid/checkout',
    };
    let authReads = 0, providerCalls = 0;
    const handler = make({
      getEnv: key => env[key],
      createClient: () => ({ auth: { getUser: async () => {
        authReads++;
        return { data: {user: null} };
      } } }),
      fetcher: () => { providerCalls++; throw Error('External transport disabled'); },
    });
    for (const enabled of [true, false, true]) {
      env.PADDLE_CHECKOUT_ENABLED = String(enabled);
      const before = authReads;
      const response = await handler(new Request('https://local.invalid/billing', {
        method: 'POST', headers: { authorization: 'Bearer synthetic' },
        body: JSON.stringify({ vesselId: '00000000-0000-4000-8000-000000000001', action }),
      }));
      // With checkout enabled the synthetic request reaches authentication.
      // With checkout frozen it must stop before any identity, data or provider access.
      assert.equal(response.status, enabled ? 401 : 503);
      assert.equal(authReads - before, Number(enabled));
      assert.equal(providerCalls, 0);
    }
  });
}
