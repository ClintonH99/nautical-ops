import { getPathFromState } from '@react-navigation/native';
import { createWebLinkingConfig } from '../../src/navigation/webLinking';

describe('web page addresses', () => {
  it('checkout return targets Home and never bypasses the payment gate', () => {
    const allowed = createWebLinkingConfig(true);
    const state = allowed.getStateFromPath('/app?crewInvite=ready', allowed.config)!;
    expect(getPathFromState(state, allowed.config)).toBe('/app?crewInvite=ready');
    for (const [signedIn, restricted, expected] of [
      [false, false, '/login'],
      [true, true, '/vessel-plans'],
    ] as const) {
      const config = createWebLinkingConfig(signedIn, restricted);
      const blocked = config.getStateFromPath('/app?crewInvite=ready', config.config)!;
      expect(getPathFromState(blocked, config.config)).toBe(expected);
    }
  });
  it('restricts crew deep links to the lockout screen only after confirmed payment restriction', () => {
    const config = createWebLinkingConfig(true, false, true);
    for (const path of ['/login', '/app', '/crew', '/vessel-plans', '/vessel-access']) {
      const state = config.getStateFromPath(path, config.config)!;
      expect(getPathFromState(state, config.config)).toBe('/vessel-access');
    }
  });
  it.each(['/app', '/captain-welcome'] as const)('returns old plans links to %s in Free Mode', (path) => {
    const config = createWebLinkingConfig(true, false, false, path);
    for (const old of ['/vessel-plans?promo=old', '/VesselPlans', '/vessel-access']) {
      const state = config.getStateFromPath(old, config.config)!;
      expect(getPathFromState(state, config.config)).toBe(path);
    }
  });
  const linking = createWebLinkingConfig(true);
  const parse = (path: string) => linking.getStateFromPath(path, linking.config)!;
  it.each(['/maintenance/log', '/safety/equipment', '/settings/profile', '/logs/fuel'])(
    'preserves an absolute %s on a direct load',
    (path) => {
      const state = parse(path);
      expect(state.routes[state.routes.length - 1].path).toBe(path);
      expect(getPathFromState(state, linking.config)).toBe(path);
    }
  );
  it('keeps edit identifiers on reload', () => {
    const state = parse('/maintenance/edit?logId=record-123');
    expect(state.routes[0].params).toEqual({ logId: 'record-123' });
  });
  it.each([
    ['/HoursOfRest', '/hours-of-rest'],
    ['/WatchDuties', '/watch-duties'],
    ['/Uniforms', '/uniforms'],
    ['/Notepad', '/notepad'],
  ])('keeps legacy %s bookmarks accessible', (legacy, canonical) => {
    expect(getPathFromState(parse(legacy), linking.config)).toBe(canonical);
    expect(getPathFromState(parse(canonical), linking.config)).toBe(canonical);
  });
  it('uses a dashboard address distinct from the public landing page', () => {
    expect(getPathFromState(parse('/login'), linking.config)).toBe('/app');
    expect(getPathFromState(parse('/app'), linking.config)).toBe('/app');
  });
  it('does not make protected screens accessible when signed out or payment restricted', () => {
    for (const [authenticated, restricted, expected] of [
      [false, false, '/login'],
      [true, true, '/vessel-plans'],
    ] as const) {
      const config = createWebLinkingConfig(authenticated, restricted);
      const state = config.getStateFromPath('/crew', config.config)!;
      expect(getPathFromState(state, config.config)).toBe(expected);
    }
  });
});
