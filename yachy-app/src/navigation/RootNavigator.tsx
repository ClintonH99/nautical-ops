/**
 * Root Navigation
 * Handles auth flow and main navigation
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  NavigationContainer,
  DefaultTheme,
  useNavigationContainerRef,
} from '@react-navigation/native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import {
  View,
  Text,
  Image,
  TouchableOpacity,
  StyleSheet,
  Platform,
  AppState,
  AccessibilityInfo,
} from 'react-native';
import { PostHogProvider } from 'posthog-react-native';
import { posthog } from '../config/posthog';
import { createWebLinkingConfig } from './webLinking';
import { AccessModeProvider, useAccessMode } from '../hooks/useAccessMode';
import { Button } from '../components';
import { VesselAccessScreen } from '../screens/VesselAccessScreen';
import { ManageDevicesScreen } from '../screens/ManageDevicesScreen';
import { LostDeviceScreen } from '../screens/LostDeviceScreen';
import {
  WelcomeScreen,
  LoginScreen,
  CreateAccountChoiceScreen,
  RegisterScreen,
  RegisterCaptainScreen,
  RegisterCrewScreen,
  JoinVesselScreen,
  SettingsScreen,
  ProfileScreen,
  VesselSettingsScreen,
  VesselPlansScreen,
  CrewManagementScreen,
  RotationalGroupsScreen,
  SeaMilesReviewScreen,
  UpcomingTripsScreen,
  GuestTripsScreen,
  BossTripsScreen,
  AddEditTripScreen,
  CrewLeaveScreen,
  AddEditCrewLeaveScreen,
  PreDepartureChecklistScreen,
  AddEditPreDepartureChecklistScreen,
  ViewPreDepartureChecklistScreen,
  DeliveryTripsScreen,
  TripColorSettingsScreen,
  TasksScreen,
  TasksListScreen,
  AddEditTaskScreen,
  OverdueTasksScreen,
  UpcomingTasksScreen,
  CompletedTasksScreen,
  YardPeriodJobsScreen,
  AddEditYardJobScreen,
  MaintenanceHomeScreen,
  MaintenanceLogScreen,
  AddEditMaintenanceLogScreen,
  ImportExportScreen,
  TasksCalendarScreen,
  WatchKeepingScreen,
  HoursOfRestScreen,
  WatchDutiesScreen,
  SignatureSetupScreen,
  RestDayEntryScreen,
  RestToBeConfirmedScreen,
  WatchScheduleScreen,
  CreateWatchTimetableScreen,
  ShoppingListCategoryScreen,
  ShoppingListScreen,
  AddEditShoppingListScreen,
  InventoryScreen,
  ForgotPasswordScreen,
  AddEditInventoryItemScreen,
  UniformsScreen,
  AddEditUniformScreen,
  DepartmentColorSettingsScreen,
  ThemeSettingsScreen,
  NotificationSettingsScreen,
  FAQScreen,
  TermsConditionsScreen,
  PrivacyPolicyScreen,
  RefundPolicyScreen,
  VesselLogsScreen,
  GeneralWasteLogScreen,
  VesselLogHistoryScreen,
  AddEditGeneralWasteLogScreen,
  FuelLogScreen,
  AddEditFuelLogScreen,
  FuelInventoryScreen,
  FuelHistoryScreen,
  FuelSetupScreen,
  FuelTransfersScreen,
  FuelTransferScreen,
  PumpOutLogScreen,
  AddEditPumpOutLogScreen,
  ContractorDatabaseScreen,
  AddEditContractorScreen,
  NotepadScreen,
  FutureUpdatesScreen,
  AddEditNoteScreen,
  VesselCrewSafetyScreen,
  MySeaMilesScreen,
  AddEditSeaMileScreen,
  MusterStationScreen,
  CreateMusterStationScreen,
  SafetyEquipmentScreen,
  CreateSafetyEquipmentScreen,
  RulesScreen,
  CreateRulesScreen,
} from '../screens';
import { CreateVesselScreen, CaptainWelcomeScreen } from '../screens';
import { MainTabsNavigator } from './MainTabsNavigator';
import {
  useAuthStore,
  useDepartmentColorStore,
  useThemeStore,
  BACKGROUND_THEMES,
  LOGIN_NOTICE_STORAGE_KEY,
  PAYMENT_RESTRICTION_STORAGE_KEY,
  CREW_RESTRICTION_STORAGE_KEY,
} from '../store';
import authService from '../services/auth';
import { supabase, SUPABASE_AUTH_STORAGE_KEY } from '../services/supabase';
import { startRealtimeSync, stopRealtimeSync } from '../services/realtimeSync';
import { evaluateAccountAccess } from '../services/accountAccess';
import { DEVICE_LIMIT_MESSAGE, DEVICE_SESSION_REVOKED_MESSAGE } from '../services/deviceAccess';
import { BrowserSessionBoundary } from '../components/BrowserSessionBoundary';
import { useBrowserSessionLease, isBrowserSessionVisible } from '../services/browserSessionLease';
import { reconcileAppleSubscription } from '../services/iap';
import { syncPushTokenForCurrentDevice } from '../services/notifications';
import { notificationDestination } from '../utils/notificationDestination';
import { COLORS } from '../constants/theme';
import { readTransport } from '../services/supabase';
import { vesselTransitionRoute } from '../utils/access';
import { vesselNavigationState } from '../utils/vesselNavigation';
import { getRenewableSessionUserId } from '../utils/cachedSession';
import { setOfflineRoute } from '../offline/runtime';
import { InventoryAutoSaveSync } from '../hooks/useInventoryAutoSave';
import { isSentryEnabled, sentryNavigationIntegration, setSentryUserContext } from '../lib/sentry';

const Stack = createNativeStackNavigator();

/** Web URL paths: split by auth state so parsed URLs always target mounted screens */

// ROUTING RULE: Users with an account AND assigned to a vessel always go to Home (MainTabs).
// CaptainWelcome (create vessel) is ONLY for captains who have no vessel yet.
// Keep the historical route registered for bookmarks. Its billing component
// mounts only after the server confirms Paid Mode.
function CommercialRoute(props: any) {
  const { mode, refresh } = useAccessMode();
  const { user, captainPaymentRequired, crewPaymentRequired } = useAuthStore();
  const restricted = captainPaymentRequired || crewPaymentRequired;
  const destination = user?.role === 'CAPTAIN_MOV' && !user.vesselId ? 'CaptainWelcome' : 'MainTabs';
  useEffect(() => {
    if (mode === 'free' && !restricted) {
      props.navigation.reset({ index: 0, routes: [{ name: destination }] });
    }
  }, [mode, restricted, destination, props.navigation]);
  if (mode === 'paid') {
    return props.route.name === 'VesselAccess' ? <VesselAccessScreen /> : <VesselPlansScreen {...props} />;
  }
  return <View style={styles.loadingContainer}>
    <Text>{mode === 'free' ? 'Checking vessel access…' : 'Connect to check vessel access.'}</Text>
    {mode === 'unknown' && <Button title="Retry" onPress={refresh} />}
    {!restricted && <Button title="Continue" onPress={() => props.navigation.reset({
      index: 0, routes: [{ name: destination }],
    })} />}
  </View>;
}

export const RootNavigator = () => (
  <AccessModeProvider><AppNavigator /></AccessModeProvider>
);

const AppNavigator = () => {
  const { mode } = useAccessMode();
  const {
    isAuthenticated,
    isLoading,
    setUser,
    setLoading,
    user,
    captainPaymentRequired,
    crewPaymentRequired,
    setCrewPaymentRequired,
    setCaptainPaymentRequired,
    setLoginNotice,
  } = useAuthStore();
  const isCaptain = user?.role === 'CAPTAIN_MOV';
  const browserLease = useBrowserSessionLease();
  const sessionBlocked = browserLease.userId === user?.id && browserLease.status !== 'allowed';
  const hasVessel = !!user?.vesselId;
  const navigationRef = useNavigationContainerRef<Record<string, object | undefined>>();
  // Preserve presentation intent while the existing server gate refreshes or
  // sign-in finishes. This flag never changes an access decision.
  const checkoutReturn = useRef(
    Platform.OS === 'web' &&
    typeof window !== 'undefined' &&
    window.location?.pathname === '/app' &&
    new URLSearchParams(window.location.search).get('crewInvite') === 'ready'
  );
  const previousVesselProfile = useRef(user);
  useEffect(() => {
    const destination = vesselTransitionRoute(previousVesselProfile.current, user);
    previousVesselProfile.current = user;
    if (destination && !captainPaymentRequired && !crewPaymentRequired && navigationRef.isReady()) {
      navigationRef.resetRoot(vesselNavigationState(destination));
    }
  }, [user, navigationRef, captainPaymentRequired, crewPaymentRequired]);
  const lastHandledNotificationId = useRef<string | null>(null);
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0);
  const [startupError, setStartupError] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const accessRequest = useRef<{ key: string; promise: Promise<boolean> } | null>(null);
  // Welcome: logged-out cold start only. Logged-in users skip Welcome (straight to MainTabs / CaptainWelcome).
  // Per ADMIN rule: Crew members never see CaptainWelcome - go straight to MainTabs
  const initialRoute = !isAuthenticated
    ? 'Login'
    : crewPaymentRequired
      ? 'VesselAccess'
      : captainPaymentRequired
        ? 'VesselPlans'
        : isCaptain && !hasVessel
          ? 'CaptainWelcome'
          : 'MainTabs';
  const backgroundTheme = useThemeStore((s) => s.backgroundTheme);
  const themeColors = BACKGROUND_THEMES[backgroundTheme];

  const loadTheme = useThemeStore((s) => s.loadTheme);

  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduceMotion);
    const listener = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => listener.remove();
  }, []);

  useEffect(() => {
    readTransport.invalidate();
  }, [user?.id, user?.vesselId, user?.role]);

  useEffect(() => {
    if (isSentryEnabled) {
      sentryNavigationIntegration.registerNavigationContainer(navigationRef);
    }
  }, [navigationRef]);

  useEffect(() => {
    setSentryUserContext(
      user
        ? {
            id: user.id,
            role: user.role,
            vesselId: user.vesselId,
          }
        : null
    );
  }, [user]);

  // Keep this installation's token fresh after login and app resume. This
  // never displays the permission prompt; users still opt in from Settings.
  useEffect(() => {
    if (
      !isAuthenticated ||
      !user?.id ||
      captainPaymentRequired ||
      crewPaymentRequired ||
      Platform.OS === 'web'
    )
      return;

    let active = true;
    const syncToken = () => {
      if (!active) return;
      void syncPushTokenForCurrentDevice(user.id).catch((error) => {
        if (__DEV__) console.warn('[Notifications] Token refresh unavailable:', error);
      });
    };

    const timer = setTimeout(syncToken, 2000);
    const appStateSubscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') syncToken();
    });

    return () => {
      active = false;
      clearTimeout(timer);
      appStateSubscription.remove();
    };
  }, [captainPaymentRequired, crewPaymentRequired, isAuthenticated, user?.id]);

  // Notification taps open their related record screen when possible.
  useEffect(() => {
    if (Platform.OS === 'web') return;

    const openNotification = (response: Notifications.NotificationResponse | null) => {
      if (
        !response ||
        !isAuthenticated ||
        captainPaymentRequired ||
        crewPaymentRequired ||
        !navigationRef.isReady()
      ) {
        return;
      }

      const identifier = response.notification.request.identifier;
      if (lastHandledNotificationId.current === identifier) return;

      const data = response.notification.request.content.data as Record<string, unknown>;
      const destination = notificationDestination(data || {}, user?.vesselId);
      const navigateFromPush = navigationRef.navigate as unknown as (
        screen: string,
        params?: Record<string, string>
      ) => void;

      lastHandledNotificationId.current = identifier;
      if (destination) navigateFromPush(destination.screen, destination.params);
      void Notifications.clearLastNotificationResponseAsync();
    };

    const subscription = Notifications.addNotificationResponseReceivedListener(openNotification);
    void Notifications.getLastNotificationResponseAsync().then(openNotification);

    return () => subscription.remove();
  }, [captainPaymentRequired, crewPaymentRequired, isAuthenticated, navigationRef, user?.vesselId]);

  const applyAccountAccess = useCallback(
    async (candidate: NonNullable<typeof user>): Promise<boolean> => {
      if (useAuthStore.getState().deferUserUpdate) return false;
      const key = JSON.stringify(candidate);
      if (accessRequest.current?.key === key) return accessRequest.current.promise;
      const startingUser = useAuthStore.getState().user;
      const operation = (async () => {
        const decision = await evaluateAccountAccess(candidate);
        if (
          useAuthStore.getState().deferUserUpdate ||
          useAuthStore.getState().user !== startingUser
        )
          return false;

        if (decision.state === 'unavailable') {
          // A connectivity/backend failure must not create a new restriction or
          // clear one that the server already confirmed earlier.
          setUser(candidate);
          return (
            !useAuthStore.getState().captainPaymentRequired &&
            !useAuthStore.getState().crewPaymentRequired
          );
        }

        if (decision.state === 'active_session_limit_reached') {
          setLoginNotice(null);
          setUser(candidate);
          return false;
        }

        if (
          decision.state === 'device_limit_reached' ||
          decision.state === 'device_session_revoked'
        ) {
          setLoginNotice(
            decision.state === 'device_session_revoked'
              ? DEVICE_SESSION_REVOKED_MESSAGE
              : DEVICE_LIMIT_MESSAGE
          );
          setCaptainPaymentRequired(false);
          try {
            await supabase.auth.signOut({ scope: 'local' });
          } catch {
            /* best-effort local sign-out */
          }
          setUser(null);
          return false;
        }

        if (decision.state === 'crew_payment_required') {
          setLoginNotice(null);
          setCaptainPaymentRequired(false);
          setUser(candidate);
          setCrewPaymentRequired(true);
          return false;
        }

        if (decision.state === 'captain_payment_required') {
          setCrewPaymentRequired(false);
          setLoginNotice(null);
          setCaptainPaymentRequired(true);
          setUser(candidate);
          return false;
        }

        setLoginNotice(null);
        setCaptainPaymentRequired(false);
        setCrewPaymentRequired(false);
        setUser(candidate);
        return true;
      })();
      accessRequest.current = { key, promise: operation };
      try {
        return await operation;
      } finally {
        if (accessRequest.current?.promise === operation) accessRequest.current = null;
      }
    },
    [setCaptainPaymentRequired, setCrewPaymentRequired, setLoginNotice, setUser]
  );

  useEffect(() => {
    let mounted = true;
    const BOOTSTRAP_MAX_MS = 12000;
    setStartupError(false);

    // Phase 1 - local reads only. Nothing here touches the network, so it
    // finishes in milliseconds and the app is on screen before any request
    // is made. This is what makes a cold start feel instant.
    const renderFromCache = async (): Promise<boolean> => {
      try {
        const [cached, storedAuth, storedNotice, storedPaymentRestriction, storedCrewRestriction] =
          await Promise.all([
            AsyncStorage.getItem('nautical_ops_cached_user'),
            AsyncStorage.getItem(SUPABASE_AUTH_STORAGE_KEY),
            AsyncStorage.getItem(LOGIN_NOTICE_STORAGE_KEY),
            AsyncStorage.getItem(PAYMENT_RESTRICTION_STORAGE_KEY),
            AsyncStorage.getItem(CREW_RESTRICTION_STORAGE_KEY),
            loadTheme().catch(() => {
              /* theme load is non-critical */
            }),
          ]);

        if (storedNotice) setLoginNotice(storedNotice);
        if (storedPaymentRestriction === 'true') setCaptainPaymentRequired(true);
        if (storedCrewRestriction === 'true') setCrewPaymentRequired(true);

        let hasUsableLocalSession = false;
        let sessionUserId: string | null = null;
        try {
          const rawAuth =
            Platform.OS === 'web' && typeof localStorage !== 'undefined'
              ? localStorage.getItem(SUPABASE_AUTH_STORAGE_KEY)
              : storedAuth;
          sessionUserId = getRenewableSessionUserId(rawAuth);
          hasUsableLocalSession = !!sessionUserId;
        } catch {
          /* malformed auth storage is handled as signed out below */
        }

        if (!hasUsableLocalSession) {
          // No renewable session: show Login immediately.
          await AsyncStorage.removeItem('nautical_ops_cached_user');
          if (mounted) {
            setUser(null);
            setLoading(false);
          }
          return false;
        }

        if (cached && mounted) {
          const parsed = JSON.parse(cached);
          if (parsed?.id === sessionUserId) {
            setUser(parsed);
            setLoading(false);
            return true;
          }
        }
        // A renewable session without a matching profile remains on the stable startup view.
        if (hasUsableLocalSession) return false;
      } catch {
        /* cache is best-effort */
      }
      // No cached user means Login is the safest immediately usable screen.
      // Do not hold first launch behind the network session/profile request.
      if (mounted) setLoading(false);
      return false;
    };

    // Phase 2 - the session check and profile refresh, run behind the UI the
    // user is already looking at. If it turns out the session is dead, the
    // user is corrected out of the app from here.
    const runBootstrap = async (renderedFromCache: boolean) => {
      const startingUser = useAuthStore.getState().user;
      try {
        const session = await authService.getSession({ throwOnTransient: true });
        if (!mounted) return;
        if (
          useAuthStore.getState().user !== startingUser ||
          useAuthStore.getState().deferUserUpdate
        )
          return;

        if (!session?.user) {
          // Rendered from cache but the session is gone - sign them back out.
          setUser(null);
          setLoading(false);
          return;
        }

        let userData = renderedFromCache
          ? await authService.getUserProfile(session.user.id)
          : await authService.getUserProfileWithRetry(session.user.id);

        if (!userData) throw new Error('Profile temporarily unavailable');

        if (mounted && userData) {
          const isCaptain = userData.role === 'CAPTAIN_MOV';
          if (isCaptain && !userData.vesselId) {
            const refetch = await authService.getUserProfile(session.user.id);
            if (mounted && refetch?.vesselId) userData = refetch;
          }
          if (
            mounted &&
            useAuthStore.getState().user === startingUser &&
            !useAuthStore.getState().deferUserUpdate
          ) {
            await applyAccountAccess(userData);
            setLoading(false);
          }
        }
      } catch (error) {
        if (__DEV__) console.warn('Auth check unavailable:', error);
        if (mounted && !renderedFromCache) setStartupError(true);
      }
    };

    let unsubscribeAuth: (() => void) | undefined;

    const handleAuthChange = async (user: Parameters<typeof setUser>[0]) => {
      try {
        // Password reset verifies an OTP, which signs the user in mid-flow.
        // Without this guard the stack remounts and ForgotPasswordScreen is
        // destroyed before the new password is ever set.
        if (useAuthStore.getState().deferUserUpdate) return;
        if (!user) {
          setUser(null);
          return;
        }
        if (user.role === 'CAPTAIN_MOV' && !user.vesselId) {
          const refetch = await authService.getUserProfile(user.id);
          await applyAccountAccess(refetch?.vesselId ? refetch : user);
        } else {
          await applyAccountAccess(user);
        }
      } catch (error) {
        if (__DEV__) console.error('Auth listener error:', error);
      } finally {
        setLoading(false);
      }
    };

    void (async () => {
      const renderedFromCache = await renderFromCache();
      if (!mounted) return;

      try {
        const { data: authListener } = authService.onAuthStateChange(
          handleAuthChange,
          () => useAuthStore.getState().deferUserUpdate
        );
        unsubscribeAuth = () => authListener?.subscription?.unsubscribe();
        const timeout = setTimeout(() => {
          if (mounted && !renderedFromCache && useAuthStore.getState().isLoading)
            setStartupError(true);
        }, BOOTSTRAP_MAX_MS);
        try {
          await runBootstrap(renderedFromCache);
        } finally {
          clearTimeout(timeout);
        }
        if (!mounted) return;

        if (
          Platform.OS !== 'web' &&
          AppState.currentState === 'active' &&
          useAuthStore.getState().isAuthenticated
        ) {
          supabase.auth.startAutoRefresh();
        }
      } finally {
        // Only matters on a first launch with no cache. For a returning user
        // loading was already cleared before the network was touched.
        if (mounted && useAuthStore.getState().isAuthenticated) setLoading(false);
      }
    })();

    return () => {
      mounted = false;
      unsubscribeAuth?.();
    };
  }, [
    applyAccountAccess,
    loadTheme,
    setCaptainPaymentRequired,
    setLoading,
    setLoginNotice,
    setUser,
    bootstrapAttempt,
  ]);

  const loadDepartmentColorOverrides = useDepartmentColorStore((s) => s.loadOverrides);
  useEffect(() => {
    if (!isAuthenticated) return;
    const t = setTimeout(() => {
      loadDepartmentColorOverrides();
    }, 0);
    return () => clearTimeout(t);
  }, [isAuthenticated, loadDepartmentColorOverrides]);

  // Realtime sync: keep app and web in sync when data changes on either platform
  useEffect(() => {
    if (!isAuthenticated || !user?.id) {
      stopRealtimeSync();
      return;
    }
    const t = setTimeout(() => {
      startRealtimeSync(user.id, user.vesselId, {
        onUserUpdated: (u) => {
          // CreateVesselScreen defers setUser until "Go to Home" to avoid stack remount
          if (useAuthStore.getState().deferUserUpdate) return;
          if (u) void applyAccountAccess(u);
          else setUser(null);
        },
      });
    }, 0);
    return () => {
      clearTimeout(t);
      stopRealtimeSync();
    };
  }, [applyAccountAccess, isAuthenticated, user?.id, user?.vesselId, setUser]);

  // Subscription/device access is checked on app resume and periodically while
  // open. Restricted Captains are refreshed every 15 seconds so a successful
  // payment unlocks promptly without exposing provider records via Realtime.
  useEffect(() => {
    if (!isAuthenticated || !user?.id) return;
    let active = true;
    let checking = false;

    const checkAccess = async () => {
      if (Platform.OS === 'web' && !isBrowserSessionVisible()) return;
      if (checking) return;
      checking = true;
      try {
        const currentUser = useAuthStore.getState().user;
        if (active && currentUser) await applyAccountAccess(currentUser);
      } finally {
        checking = false;
      }
    };

    const interval = setInterval(
      checkAccess,
      captainPaymentRequired || crewPaymentRequired ? 15_000 : 300_000
    );

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [applyAccountAccess, captainPaymentRequired, crewPaymentRequired, isAuthenticated, user?.id]);

  // Existing Apple subscriptions created before server notifications need one
  // verified refresh to link their transaction chain to the vessel. Run it in
  // the background after first paint, at most once every 24 hours.
  useEffect(() => {
    if (
      Platform.OS !== 'ios' ||
      !isAuthenticated ||
      user?.role !== 'CAPTAIN_MOV' ||
      !user.vesselId
    ) {
      return;
    }

    let active = true;
    const storageKey = `nautical_ops_apple_reconcile_${user.vesselId}`;
    const timer = setTimeout(() => {
      void (async () => {
        const lastAttempt = Number(await AsyncStorage.getItem(storageKey));
        if (Number.isFinite(lastAttempt) && Date.now() - lastAttempt < 24 * 60 * 60 * 1000) return;
        await AsyncStorage.setItem(storageKey, String(Date.now()));
        const refreshed = await reconcileAppleSubscription(user.vesselId!);
        const currentUser = useAuthStore.getState().user;
        if (active && refreshed && currentUser) await applyAccountAccess(currentUser);
      })();
    }, 1500);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [applyAccountAccess, isAuthenticated, user?.role, user?.vesselId]);

  // Resume: restart token auto-refresh and refresh profile after backgrounding (Supabase RN guidance)
  useEffect(() => {
    let active = true;
    let refreshing = false;
    let previousState = AppState.currentState;
    const onAppStateChange = (state: string) => {
      const wasBackgrounded = previousState !== 'active';
      previousState = state as typeof AppState.currentState;
      if (state === 'active') {
        supabase.auth.startAutoRefresh();
        if (!wasBackgrounded || refreshing || useAuthStore.getState().deferUserUpdate) return;
        readTransport.invalidate();
        refreshing = true;
        void (async () => {
          try {
            const session = await authService.getSession({ throwOnTransient: true });
            if (!active) return;
            if (!session?.user?.id) {
              setUser(null);
              return;
            }
            const fresh = await authService.getUserProfile(session.user.id);
            if (active && fresh && useAuthStore.getState().user?.id === fresh.id)
              await applyAccountAccess(fresh);
          } catch (error) {
            if (__DEV__) console.warn('Resume refresh unavailable:', error);
          } finally {
            refreshing = false;
          }
        })();
      } else {
        supabase.auth.stopAutoRefresh();
      }
    };

    const sub = AppState.addEventListener('change', onAppStateChange);
    return () => {
      active = false;
      sub.remove();
    };
  }, [applyAccountAccess, setUser]);

  if (isLoading) {
    return (
      <View style={[styles.loadingContainer, { backgroundColor: themeColors.background }]}>
        <Image
          source={require('../../assets/nautical-ops-vessel-logo.png')}
          style={{ width: 72, height: 72 }}
          resizeMode="contain"
        />
        <Text
          style={{ color: themeColors.textPrimary, fontSize: 24, fontWeight: '700', marginTop: 16 }}
        >
          Nautical Ops
        </Text>
        {startupError && (
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => setBootstrapAttempt((attempt) => attempt + 1)}
            style={{ padding: 20 }}
          >
            <Text style={{ color: themeColors.textSecondary }}>
              Unable to reconnect. Tap to retry.
            </Text>
          </TouchableOpacity>
        )}
      </View>
    );
  }

  const navTheme = {
    ...DefaultTheme,
    dark: themeColors.isDark,
    colors: {
      ...DefaultTheme.colors,
      primary: COLORS.primary,
      background: themeColors.background,
      card: themeColors.background,
      text: themeColors.textPrimary,
      border: themeColors.surfaceAlt,
      notification: COLORS.danger,
    },
  };

  const webLinking =
    Platform.OS === 'web'
      ? createWebLinkingConfig(isAuthenticated, captainPaymentRequired, crewPaymentRequired,
          mode === 'free' ? (isCaptain && !hasVessel ? '/captain-welcome' : '/app') : undefined)
      : undefined;

  return (
    <NavigationContainer
      ref={navigationRef}
      theme={navTheme}
      linking={webLinking}
      onReady={() => setOfflineRoute(navigationRef.getCurrentRoute()?.name ?? null)}
      onStateChange={() => {
        setOfflineRoute(navigationRef.getCurrentRoute()?.name ?? null);
        const current = navigationRef.getCurrentRoute() as
          | { name: string; params?: { crewInvite?: string } }
          | undefined;
        if (current?.name === 'Home' && current.params?.crewInvite !== 'ready') {
          checkoutReturn.current = false;
        }
      }}
      fallback={
        <View style={[styles.loadingContainer, { backgroundColor: themeColors.background }]}>
          <Image
            source={require('../../assets/nautical-ops-vessel-logo.png')}
            style={{ width: 72, height: 72 }}
            resizeMode="contain"
          />
        </View>
      }
    >
      <BrowserSessionBoundary userId={user?.id} checkAccess={async () => {
        const current = useAuthStore.getState().user;
        if (current) await applyAccountAccess(current);
      }}>
      <PostHogProvider
        client={posthog}
        autocapture={{
          captureScreens: false,
          captureTouches: true,
          propsToCapture: ['testID'],
        }}
      >
        {!sessionBlocked && !captainPaymentRequired && !crewPaymentRequired && <InventoryAutoSaveSync />}
        <Stack.Navigator
          key={isAuthenticated ? `main-${initialRoute}` : 'auth'}
          initialRouteName={initialRoute}
          screenOptions={{
            animation: reduceMotion ? 'none' : 'fade',
            animationDuration: 180,
            headerStyle: {
              backgroundColor: themeColors.surface,
            },
            headerShadowVisible: false,
            headerTintColor: themeColors.isDark ? COLORS.white : themeColors.textPrimary,
            headerTitleStyle: {
              fontWeight: 'bold',
            },
            headerBackTitle: 'Back',
            contentStyle: { backgroundColor: themeColors.background },
          }}
        >
          {!isAuthenticated ? (
            // Auth Stack
            <>
              <Stack.Screen
                name="Welcome"
                component={WelcomeScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen name="Login" component={LoginScreen} options={{ headerShown: false }} />
              <Stack.Screen
                name="LostDevice"
                component={LostDeviceScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="ForgotPassword"
                component={ForgotPasswordScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="CreateAccountChoice"
                component={CreateAccountChoiceScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="Register"
                component={RegisterScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="RegisterCaptain"
                component={RegisterCaptainScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="RegisterCrew"
                component={RegisterCrewScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="CreateVessel"
                component={CreateVesselScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="TermsConditions"
                component={TermsConditionsScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="PrivacyPolicy"
                component={PrivacyPolicyScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="RefundPolicy"
                component={RefundPolicyScreen}
                options={{ headerShown: false }}
              />
            </>
          ) : crewPaymentRequired ? (
            <Stack.Screen
              name="VesselAccess"
              component={CommercialRoute}
              options={{ headerShown: false }}
            />
          ) : captainPaymentRequired ? (
            <>
              <Stack.Screen
                name="VesselPlans"
                component={CommercialRoute}
                initialParams={{ paymentRestricted: true }}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="TermsConditions"
                component={TermsConditionsScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="PrivacyPolicy"
                component={PrivacyPolicyScreen}
                options={{ headerShown: false }}
              />
            </>
          ) : (
            // Main App Stack (tabs = Home, Explore, Profile)
            <>
              <Stack.Screen
                name="CaptainWelcome"
                component={CaptainWelcomeScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="MainTabs"
                component={MainTabsNavigator}
                initialParams={
                  checkoutReturn.current
                    ? { screen: 'Home', params: { crewInvite: 'ready' } }
                    : undefined
                }
                options={{
                  headerShown: false,
                  title: 'Home',
                  headerBackTitle: 'Back',
                }}
              />
              <Stack.Screen
                name="JoinVessel"
                component={JoinVesselScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="CreateVessel"
                component={CreateVesselScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen name="FAQHelp" component={FAQScreen} options={{ headerShown: false }} />
              <Stack.Screen
                name="Settings"
                component={SettingsScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="ManageDevices"
                component={ManageDevicesScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="AccountProfile"
                component={ProfileScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="VesselPlans"
                component={CommercialRoute}
                options={{
                  title: 'Vessel Plans',
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="VesselSettings"
                component={VesselSettingsScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="CrewManagement"
                component={CrewManagementScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="RotationalGroups"
                component={RotationalGroupsScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="SeaMilesReview"
                component={SeaMilesReviewScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="UpcomingTrips"
                component={UpcomingTripsScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="GuestTrips"
                component={GuestTripsScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="BossTrips"
                component={BossTripsScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="AddEditTrip"
                component={AddEditTripScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="CrewLeave"
                component={CrewLeaveScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="AddEditCrewLeave"
                component={AddEditCrewLeaveScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="VesselCrewSafety"
                component={VesselCrewSafetyScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="MySeaMiles"
                component={MySeaMilesScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="AddEditSeaMile"
                component={AddEditSeaMileScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="MusterStation"
                component={MusterStationScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="CreateMusterStation"
                component={CreateMusterStationScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="SafetyEquipment"
                component={SafetyEquipmentScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="CreateSafetyEquipment"
                component={CreateSafetyEquipmentScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen name="Rules" component={RulesScreen} options={{ headerShown: false }} />
              <Stack.Screen
                name="CreateRules"
                component={CreateRulesScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="PreDepartureChecklist"
                component={PreDepartureChecklistScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="AddEditPreDepartureChecklist"
                component={AddEditPreDepartureChecklistScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="ViewPreDepartureChecklist"
                component={ViewPreDepartureChecklistScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="DeliveryTrips"
                component={DeliveryTripsScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="TripColorSettings"
                component={TripColorSettingsScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen name="Tasks" component={TasksScreen} options={{ headerShown: false }} />
              <Stack.Screen
                name="TasksList"
                component={TasksListScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="AddEditTask"
                component={AddEditTaskScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="OverdueTasks"
                component={OverdueTasksScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="UpcomingTasks"
                component={UpcomingTasksScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="CompletedTasks"
                component={CompletedTasksScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="TasksCalendar"
                component={TasksCalendarScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="YardPeriodJobs"
                component={YardPeriodJobsScreen}
                options={{
                  // Back button, title and export live in the screen body.
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="AddEditYardJob"
                component={AddEditYardJobScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="MaintenanceHome"
                component={MaintenanceHomeScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="MaintenanceLog"
                component={MaintenanceLogScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="AddEditMaintenanceLog"
                component={AddEditMaintenanceLogScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="ImportExport"
                component={ImportExportScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="WatchKeeping"
                component={WatchKeepingScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="HoursOfRest"
                component={HoursOfRestScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="WatchDuties"
                component={WatchDutiesScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="SignatureSetup"
                component={SignatureSetupScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="RestDayEntry"
                component={RestDayEntryScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="RestToBeConfirmed"
                component={RestToBeConfirmedScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="WatchSchedule"
                component={WatchScheduleScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="CreateWatchTimetable"
                component={CreateWatchTimetableScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="ShoppingListCategory"
                component={ShoppingListCategoryScreen}
                options={{
                  // Back button and title both live in the screen body.
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="ShoppingList"
                component={ShoppingListScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="AddEditShoppingList"
                component={AddEditShoppingListScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="Inventory"
                component={InventoryScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="AddEditInventoryItem"
                component={AddEditInventoryItemScreen}
                options={({ route }: any) => ({
                  title: route.params?.itemId ? 'Edit' : 'Create',
                  headerShown: false,
                })}
              />
              <Stack.Screen
                name="Uniforms"
                component={UniformsScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="AddEditUniform"
                component={AddEditUniformScreen}
                options={({ route }: any) => ({
                  title: route.params?.uniformId ? 'Edit' : 'Create',
                  headerShown: false,
                })}
              />
              <Stack.Screen
                name="DepartmentColorSettings"
                component={DepartmentColorSettingsScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="ThemeSettings"
                component={ThemeSettingsScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="NotificationSettings"
                component={NotificationSettingsScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="TermsConditions"
                component={TermsConditionsScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="PrivacyPolicy"
                component={PrivacyPolicyScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="RefundPolicy"
                component={RefundPolicyScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="VesselLogs"
                component={VesselLogsScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="VesselLogHistory"
                component={VesselLogHistoryScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="GeneralWasteLog"
                component={GeneralWasteLogScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="AddEditGeneralWasteLog"
                component={AddEditGeneralWasteLogScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="FuelLog"
                component={FuelLogScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="AddEditFuelLog"
                component={AddEditFuelLogScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="FuelInventory"
                component={FuelInventoryScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="FuelHistory"
                component={FuelHistoryScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="FuelSetup"
                component={FuelSetupScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="FuelTransfers"
                component={FuelTransfersScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="FuelTransfer"
                component={FuelTransferScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="PumpOutLog"
                component={PumpOutLogScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="AddEditPumpOutLog"
                component={AddEditPumpOutLogScreen}
                options={{
                  headerShown: false,
                }}
              />
              <Stack.Screen
                name="ContractorDatabase"
                component={ContractorDatabaseScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="FutureUpdates"
                component={FutureUpdatesScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="Notepad"
                component={NotepadScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="AddEditNote"
                component={AddEditNoteScreen}
                options={{ headerShown: false }}
              />
              <Stack.Screen
                name="AddEditContractor"
                component={AddEditContractorScreen}
                options={{ headerShown: false }}
              />
            </>
          )}
        </Stack.Navigator>
      </PostHogProvider>
      </BrowserSessionBoundary>
    </NavigationContainer>
  );
};

const styles = StyleSheet.create({
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: COLORS.background,
  },
});
