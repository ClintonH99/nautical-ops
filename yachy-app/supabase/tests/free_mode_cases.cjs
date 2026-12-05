// Runs inside run_web_security_test's disposable PostgreSQL instance. The
// fixture already has two registered devices, a crew member and another vessel.
const assert = require('node:assert/strict');

module.exports = async function testFreeMode({ db, read, id, as, session, fingerprint }) {
  const vessel = id(1);
  const snapshot = async () =>
    (await db.query('SELECT * FROM vessel_subscriptions ORDER BY id')).rows;
  const select = async (expression, actingSession = session) =>
    (await as(10, actingSession, 'SELECT ' + expression + ' AS result'))[0].result;
  const policy = (v) => `get_vessel_access_policy('${v}')`;
  const context = (v = vessel, device = fingerprint) =>
    `get_web_offline_context('${v}', '${device}')`;
  const switchMode = (mode) =>
    db.query('UPDATE nautical_access.settings SET mode=$1 WHERE singleton', [mode]);
  const original = read('migrations/20260903152000_SERVER_SIDE_ACCESS_ENFORCEMENT.sql');
  for (const name of ['current_user_is_captain_of', 'current_user_can_manage_vessel']) {
    const start = original.indexOf('CREATE OR REPLACE FUNCTION public.' + name + '(');
    await db.exec(original.slice(start, original.indexOf('$$;', start) + 3));
  }
  await db.exec(`CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid, not_after timestamptz);
    INSERT INTO auth.sessions VALUES ('${id(session)}','${id(10)}',null);
    INSERT INTO users (id,vessel_id,role) SELECT gen_random_uuid(),'${vessel}','CREW' FROM generate_series(1,5);
    UPDATE vessels SET invite_code='FREECHECK',invite_expiry=now()+interval '1 year' WHERE id='${vessel}';`);
  await db.exec(read('migrations/20261205180000_reversible_vessel_access_policy.sql'));
  await db.exec(read('migrations/20261205190000_public_presentation_mode.sql'));
  assert.equal((await as(null, null, 'SELECT get_access_mode() AS mode'))[0].mode, 'paid');
  const originalRows = await snapshot();
  assert.equal((await select(policy(vessel))).mode, 'paid');
  assert.equal(await select(`current_user_can_access_vessel('${vessel}')`), false);
  await switchMode('free');
  assert.equal((await as(null, null, 'SELECT get_access_mode() AS mode'))[0].mode, 'free');
  for (const role of ['anon', 'authenticated', 'service_role']) {
    await db.exec('SET ROLE ' + role);
    try {
      await assert.rejects(
        db.exec("UPDATE nautical_access.settings SET mode='paid'"),
        /permission denied/
      );
    } finally {
      await db.exec('RESET ROLE');
    }
  }
  await assert.rejects(as(null, null, 'SELECT ' + policy(vessel)), /permission denied/);
  await assert.rejects(select(policy(id(2))), /Vessel access unavailable/);
  await assert.rejects(select(policy(vessel), 4000), /Vessel access unavailable/);
  const third = await as(
    10,
    4000,
    "SELECT register_user_device('third-free-mode-browser','web','Third') AS r"
  );
  assert.equal(third[0].r.allowed, false);
  assert.deepEqual(
    (await as(10, session, 'SELECT id FROM vessels')).map((r) => r.id),
    [vessel]
  );
  await assert.rejects(select(context(id(2))), /Current online access required/);
  await assert.rejects(select(context(vessel, 'wrong-device')), /Current online access required/);
  for (const status of ['revoked', 'trialing', 'canceled', 'active', 'past_due', null]) {
    // Each scenario rolls back its own synthetic subscription changes.
    await db.exec('BEGIN');
    try {
      if (status) {
        await db.query(
          `UPDATE vessel_subscriptions SET status=$1,payment_provider='paddle',
          current_period_end=now()-interval '30 days' WHERE vessel_id=$2`,
          [status, vessel]
        );
      } else {
        await db.query('DELETE FROM vessel_subscriptions WHERE vessel_id=$1', [vessel]);
      }
      assert.deepEqual(await select(policy(vessel)), { mode: 'free' });
      assert.equal(await select(`current_user_can_access_vessel('${vessel}')`), true);
      assert.equal((await select("validate_vessel_invite_code('FREECHECK')")).id, vessel);
      const grant = await select(context());
      assert.equal(grant.exp - grant.iat, 7 * 24 * 3600);
      assert.equal(grant.accessUntil, grant.exp);
      assert.deepEqual(grant.permissions.restReview, []);
      assert.deepEqual(grant.permissions.fuelAdjustments, []);
    } finally {
      await db.exec('ROLLBACK');
    }
  }
  for (const role of ['HOD', 'CAPTAIN_MOV']) {
    await db.query('UPDATE users SET role=$1 WHERE id=$2', [role, id(10)]);
    const grant = await select(context());
    assert.equal(grant.permissions.fuelAdjustments.includes('update'), true);
    assert.equal(grant.permissions.restReview.includes('update'), role === 'CAPTAIN_MOV');
  }
  await assert.rejects(select("validate_vessel_invite_code('BADCODE')"), /Invalid invite/);
  await assert.rejects(select("validate_vessel_invite_code('INVITEBB')"), /expired/);
  // Join for real, including rotation of the single-use invite, on an
  // over-capacity, revoked vessel. Only a registered device may join.
  await db.exec(`INSERT INTO auth.users VALUES ('${id(99)}');
    INSERT INTO users(id,vessel_id,role) VALUES ('${id(99)}',null,'CREW')`);
  await assert.rejects(
    as(99, 99, "SELECT join_current_user_to_vessel('FREECHECK')"),
    /device is not authorized/
  );
  await as(99, 99, "SELECT register_user_device('free-mode-new-crew-device','web','New crew')");
  const joined = await as(99, 99, "SELECT join_current_user_to_vessel('FREECHECK') AS vessel");
  assert.equal(joined[0].vessel.id, vessel);
  await assert.rejects(select("validate_vessel_invite_code('FREECHECK')"), /Invalid invite/);
  await switchMode('paid');
  assert.equal((await select(policy(vessel))).subscription.status, 'revoked');
  assert.equal(await select(`current_user_can_access_vessel('${vessel}')`), false);
  await assert.rejects(select(context()), /Current online access required/);
  assert.deepEqual(await snapshot(), originalRows);
  await db.query(
    "UPDATE vessel_subscriptions SET status='active',current_period_end=now()+interval '1 day' WHERE vessel_id=$1",
    [vessel]
  );
  const paidGrant = await select(context());
  assert.ok(paidGrant.exp - paidGrant.iat <= 86400 && paidGrant.exp - paidGrant.iat >= 86399);
  const code = (await db.query('SELECT invite_code FROM vessels WHERE id=$1', [vessel])).rows[0]
    .invite_code;
  await assert.rejects(select(`validate_vessel_invite_code('${code}')`), /crew limit/);
  console.log(
    'Free Mode passed access, invitation, role, device, offline and paid reversal checks.'
  );
};
