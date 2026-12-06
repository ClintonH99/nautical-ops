// Run after free_mode_cases against the same disposable database. No network transport.
import assert from 'node:assert/strict';
import { createOfflineAccessHandler } from '../functions/_shared/offlineAccess.mjs';
import { requireOfflineAccess, verifyOfflinePermit } from '../../src/offline/access.ts';

export async function rehearseSwitch({ db, id, as, sessions }) {
  const user = id(10), vessel = id(1);
  const day = 86400;
  const origin = 'https://local-rehearsal.vercel.app';
  const projectId = 'rehearsal';
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const trusted = { rehearsal: await crypto.subtle.exportKey('jwk', keys.publicKey) };
  const env = {
    SUPABASE_URL: 'https://rehearsal.invalid',
    WEB_OFFLINE_PREVIEW_ORIGIN: origin,
    WEB_OFFLINE_ENABLED: 'true',
    WEB_OFFLINE_SIGNING_KEY_ID: 'rehearsal',
    WEB_OFFLINE_SIGNING_JWK: JSON.stringify(await crypto.subtle.exportKey('jwk', keys.privateKey)),
  };
  const devices = [...sessions, 4500].map((session, index) => ({
    session, fingerprint: String(index + 1).repeat(64),
  }));
  async function issue({ session, fingerprint }) {
    const handler = createOfflineAccessHandler({
      getEnv: (key) => env[key],
      createClient: () => ({
        auth: { getUser: async () => ({ data: { user: { id: user } } }) },
        rpc: async (name, args) => {
          assert.equal(name, 'get_web_offline_context');
          assert.equal(args.p_vessel_id, vessel);
          assert.equal(args.p_device_id, fingerprint);
          try {
            const [row] = await as(10, session, `SELECT get_web_offline_context('${vessel}','${fingerprint}') AS grant`);
            return { data: row.grant };
          } catch (error) {
            return { error };
          }
        },
      }),
    });
    return handler(new Request(origin, {
      method: 'POST',
      headers: { origin, authorization: 'Bearer local-test' },
      body: JSON.stringify({ vesselId: vessel, deviceId: fingerprint }),
    }));
  }

  // Give both existing devices web-format identities and give the third a
  // valid identity-provider session too. Only the app's device limit distinguishes it.
  for (const [i, device] of devices.entries()) {
    await db.query('INSERT INTO auth.sessions (id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id(device.session), user]);
    if (i < 2) await db.query('UPDATE user_devices SET device_fingerprint=$1 WHERE session_id=$2', [device.fingerprint, id(device.session)]);
  }
  await db.query("UPDATE vessel_subscriptions SET current_period_end=now()+interval '30 days' WHERE vessel_id=$1", [vessel]);
  const subscriptions = () => db.query('SELECT * FROM vessel_subscriptions ORDER BY id').then(r => r.rows);
  const before = await subscriptions();
  for (const mode of ['paid', 'free', 'paid']) {
    await db.query('UPDATE nautical_access.settings SET mode=$1 WHERE singleton', [mode]);
    assert.equal((await as(null, null, 'SELECT get_access_mode() AS mode'))[0].mode, mode);
    for (const [i, device] of devices.entries()) {
      const [r] = await as(10, device.session, `SELECT register_user_device('${device.fingerprint}','web','Rehearsal') AS result`);
      assert.equal(r.result.allowed, i < 2);
      const response = await issue(device);
      assert.equal(response.status, i < 2 ? 200 : 403);
      if (i === 2) continue;
      const scope = { origin, projectId, vesselId: vessel, userId: user, sessionId: id(device.session), deviceId: device.fingerprint };
      const permit = await verifyOfflinePermit((await response.json()).token, trusted, scope);
      const { iat, exp } = permit.claims;
      assert.equal(exp - iat, 7 * day);
      const context = { scope, permit, nowMs: exp * 1000 - 1, highestObservedMs: iat * 1000, blocked: false };
      requireOfflineAccess(context, 'notes', 'update');
      for (const nowMs of [exp * 1000, exp * 1000 + 1]) {
        assert.throws(() => requireOfflineAccess({ ...context, nowMs }, 'notes', 'update'), { code: 'ONLINE_CHECK_REQUIRED' });
      }
    }
    assert.deepEqual(await subscriptions(), before);
  }
  console.log('Paid → Free → Paid passed on the same vessel: both devices admitted, third refused, signed permits locked at 168 hours, subscription records preserved.');
}
