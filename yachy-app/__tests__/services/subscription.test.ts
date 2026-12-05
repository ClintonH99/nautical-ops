const mockRpc = jest.fn();

jest.mock('../../src/services/supabase', () => ({
  supabase: { rpc: (...args: unknown[]) => mockRpc(...args) },
}));

import {
  getVesselSubscriptionAccess,
  resolveSubscriptionAccess,
} from '../../src/services/subscription';

const NOW = Date.parse('2026-09-03T12:00:00.000Z');

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sub-1',
    vessel_id: 'vessel-1',
    plan_tier: '1_5',
    billing_period: 'monthly',
    status: 'active',
    current_period_start: '2026-08-01T12:00:00.000Z',
    current_period_end: '2026-09-10T12:00:00.000Z',
    grace_period_end: null,
    payment_provider: 'apple',
    created_at: '2026-08-01T12:00:00.000Z',
    updated_at: '2026-09-01T12:00:00.000Z',
    ...overrides,
  };
}

describe('resolveSubscriptionAccess', () => {
  it('locks a Paddle trial at its exact deadline until confirmed payment, without renewal grace', () => {
    const trial = row({
      payment_provider: 'paddle',
      status: 'trialing',
      current_period_end: new Date(NOW).toISOString(),
    });
    expect(resolveSubscriptionAccess(trial, NOW - 1).state).toBe('entitled');
    expect(resolveSubscriptionAccess(trial, NOW).state).toBe('payment_required');
    expect(resolveSubscriptionAccess(trial, NOW + 86400000).state).toBe('payment_required');
    expect(
      resolveSubscriptionAccess(
        { ...trial, status: 'active', current_period_end: new Date(NOW + 86400000).toISOString() },
        NOW
      ).state
    ).toBe('entitled');
  });
  it('does not give a first failed Paddle payment legacy grace or future paid access', () => {
    expect(
      resolveSubscriptionAccess(
        row({
          payment_provider: 'paddle',
          status: 'past_due',
          current_period_end: '2026-10-01T00:00:00Z',
          grace_period_end: '2026-09-01T00:00:00Z',
        }),
        NOW
      ).state
    ).toBe('payment_required');
  });
  it('does not restrict a vessel that has never subscribed', () => {
    expect(resolveSubscriptionAccess(null, NOW).state).toBe('never_subscribed');
  });

  it('allows an active paid period', () => {
    expect(resolveSubscriptionAccess(row(), NOW).state).toBe('entitled');
  });

  it('preserves paid access after cancellation until the period ends', () => {
    expect(resolveSubscriptionAccess(row({ status: 'canceled' }), NOW).state).toBe('entitled');
  });

  it('removes access immediately after Apple confirms a refund or revocation', () => {
    expect(resolveSubscriptionAccess(row({ status: 'revoked' }), NOW).state).toBe(
      'payment_required'
    );
  });

  it('allows a failed renewal during the explicit grace period', () => {
    expect(
      resolveSubscriptionAccess(
        row({
          status: 'past_due',
          current_period_end: '2026-09-01T12:00:00.000Z',
          grace_period_end: '2026-09-17T12:00:00.000Z',
        }),
        NOW
      ).state
    ).toBe('grace_period');
  });

  it('restricts access after the explicit grace period ends', () => {
    expect(
      resolveSubscriptionAccess(
        row({
          status: 'past_due',
          current_period_end: '2026-08-18T11:59:59.000Z',
          grace_period_end: '2026-09-03T11:59:59.000Z',
        }),
        NOW
      ).state
    ).toBe('payment_required');
  });

  it('uses the 16-day fallback for legacy past-due rows', () => {
    expect(
      resolveSubscriptionAccess(
        row({ status: 'past_due', current_period_end: '2026-08-25T12:00:00.000Z' }),
        NOW
      ).state
    ).toBe('grace_period');
  });

  it('does not mistake an unrefreshed active Apple row for failed payment', () => {
    expect(
      resolveSubscriptionAccess(
        row({ status: 'active', current_period_end: '2026-08-01T12:00:00.000Z' }),
        NOW
      ).state
    ).toBe('unavailable');
  });

  it('does not grant a grace period to an expired canceled subscription', () => {
    expect(
      resolveSubscriptionAccess(
        row({ status: 'canceled', current_period_end: '2026-09-01T12:00:00.000Z' }),
        NOW
      ).state
    ).toBe('payment_required');
  });

  it('fails open as unavailable for malformed dates', () => {
    expect(resolveSubscriptionAccess(row({ current_period_end: 'not-a-date' }), NOW).state).toBe(
      'unavailable'
    );
  });

  it('does not interpret an unknown provider status as non-payment', () => {
    expect(resolveSubscriptionAccess(row({ status: 'new-provider-state' }), NOW).state).toBe(
      'unavailable'
    );
  });
});

describe('getVesselSubscriptionAccess', () => {
  beforeEach(() => mockRpc.mockReset());

  it('recognizes the empty projection after an approved test-billing archive', async () => {
    mockRpc.mockResolvedValue({ data: { mode: 'paid', subscription: null }, error: null });
    expect(await getVesselSubscriptionAccess('vessel-1')).toEqual({
      state: 'never_subscribed',
      subscription: null,
    });
  });

  it('grants free vessel access without creating a subscription', async () => {
    mockRpc.mockResolvedValue({ data: { mode: 'free' }, error: null });
    expect(await getVesselSubscriptionAccess('vessel-1')).toEqual({
      state: 'free',
      subscription: null,
    });
  });

  it.each([null, {}, { mode: 'paid' }, { mode: 'unknown' }])(
    'rejects an incomplete access policy',
    async (data) => {
      mockRpc.mockResolvedValue({ data, error: null });
      expect((await getVesselSubscriptionAccess('vessel-1')).state).toBe('unavailable');
    }
  );

  it('never treats an RPC failure as an empty subscription', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: 'Temporary outage' } });
    expect((await getVesselSubscriptionAccess('vessel-1')).state).toBe('unavailable');
  });

  it('keeps an interrupted request unconfirmed', async () => {
    mockRpc.mockRejectedValue(new Error('Connection interrupted'));
    expect((await getVesselSubscriptionAccess('vessel-1')).state).toBe('unavailable');
  });

  it('loads only the safe server-side entitlement projection', async () => {
    // Keep this RPC-focused test independent of the real calendar date.
    mockRpc.mockResolvedValue({
      data: { mode: 'paid', subscription: row({ current_period_end: '2099-09-10T12:00:00.000Z' }) },
      error: null,
    });

    const result = await getVesselSubscriptionAccess('vessel-1');

    expect(result.state).toBe('entitled');
    expect(mockRpc).toHaveBeenCalledWith('get_vessel_access_policy', {
      p_vessel_id: 'vessel-1',
    });
  });
});
