import { useAccessMode } from '../hooks/useAccessMode';
import { useOfflineImage } from '../hooks/useOfflineImage';
import { LoadingSpinner as ActivityIndicator } from '../components/LoadingSpinner';
import { useScreenState } from '../hooks/useScreenState';
/**
 * Home/Dashboard Screen
 * Fresh, minimalist design — image-centric, maritime-focused
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Dimensions,
  Modal,
  Platform,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { Calendar } from 'react-native-calendars';
import { useFocusEffect } from '@react-navigation/native';
import { Button } from '../components';
import { VesselBanner } from '../components/VesselBanner';
import { COLORS, FONTS, SPACING, BORDER_RADIUS, SIZES, SHADOWS } from '../constants/theme';
import { useAuthStore, useDepartmentColorStore, getDepartmentColor } from '../store';
import { useThemeColors } from '../hooks/useThemeColors';
import vesselService from '../services/vessel';
import tripsService from '../services/trips';
import yardJobsService from '../services/yardJobs';
import crewLeaveService, { type CrewLeaveCalendarEntry } from '../services/crewLeave';
import { useVesselTripColors, getTripTypeColorMap } from '../hooks/useVesselTripColors';
import { DEFAULT_COLORS } from '../services/tripColors';
import type { Trip, TripType, Department, YardPeriodJob } from '../types';
import {
  CREW_LEAVE_COLORS,
  CREW_LEAVE_SHORT_LABELS,
  CREW_LEAVE_TYPES,
} from '../constants/crewLeave';
import { parseLocalDate, toYYYYMMDD } from '../utils';
import { getCrewLeaveMonthRange } from '../utils/crewLeave';
import { getActiveYardJobs } from '../utils/shipyardRecords';
import { useTrialBillingReminder } from '../hooks/useTrialBillingReminder';
import { paddleCheckoutEnabled } from '../services/paddleBilling';
import { useHomeVesselName } from '../hooks/useHomeVesselName';
import { useCrewInviteWelcome } from '../hooks/useCrewInviteWelcome';

const { width } = Dimensions.get('window');
const CATEGORY_SIZE = (width - SPACING.xl * 2 - SPACING.md * 2) / 3;

// Default vessel banner when none set (per ADMIN/Rules/DEFAULT_VESSEL_BANNER.md)
const DEFAULT_BANNER_IMAGE = require('../../assets/default-vessel-banner.png');

const CATEGORY_IMAGES: Record<string, string> = {
  trips: 'https://images.unsplash.com/photo-1544551763-46a013bb70d5?w=400',
  tasks: 'https://images.unsplash.com/photo-1439066615861-d1af74d74000?w=400',
  maintenance: 'https://images.unsplash.com/photo-1564415315949-7a0c4c73aade?w=400',
};

type MarkedDates = {
  [date: string]: { startingDay?: boolean; endingDay?: boolean; color: string; textColor?: string };
};

function getMarkedDatesFromTrips(trips: Trip[], typeColorMap: Record<string, string>): MarkedDates {
  const byDate: Record<string, Array<{ tripType: string; startKey: string; endKey: string }>> = {};
  const visibleTrips = trips.filter((t) => t.type !== 'YARD_PERIOD');
  visibleTrips.forEach((trip) => {
    const startKey = trip.startDate.slice(0, 10);
    const endKey = trip.endDate.slice(0, 10);
    const start = parseLocalDate(trip.startDate);
    const end = parseLocalDate(trip.endDate);
    for (let d = new Date(start.getTime()); d <= end; d.setDate(d.getDate() + 1)) {
      const key = toYYYYMMDD(d);
      if (!byDate[key]) byDate[key] = [];
      byDate[key].push({ tripType: trip.type, startKey, endKey });
    }
  });
  const marked: MarkedDates = {};
  Object.entries(byDate).forEach(([date, entries]) => {
    const seen = new Set<string>();
    const periods = entries
      .filter((e) => {
        if (seen.has(e.tripType)) return false;
        seen.add(e.tripType);
        return true;
      })
      .map((e) => ({
        startingDay: true,
        endingDay: true,
        color: typeColorMap[e.tripType] ?? COLORS.primary,
      }));
    (marked as any)[date] = { periods };
  });
  return marked;
}

function getMarkedDatesFromYardJobs(
  yardJobs: YardPeriodJob[],
  getDeptColor: (dept: string) => string
): MarkedDates {
  const marked: MarkedDates = {};
  // Track which colours are already on a given day so several jobs from the
  // same department collapse into a single line rather than stacking.
  const seen: Record<string, Set<string>> = {};

  const addMark = (key: string, color: string) => {
    if (!seen[key]) seen[key] = new Set();
    if (seen[key].has(color)) return;
    seen[key].add(color);
    if (!(marked as any)[key]) (marked as any)[key] = { periods: [] };
    (marked as any)[key].periods.push({ startingDay: true, endingDay: true, color });
  };

  yardJobs.forEach((job) => {
    if (!job.startDate || !job.endDate) return;
    const color = getDeptColor(job.department);
    const start = parseLocalDate(job.startDate);
    const end = parseLocalDate(job.endDate);
    for (let date = new Date(start); date <= end; date.setDate(date.getDate() + 1)) {
      addMark(toYYYYMMDD(date), color);
    }
  });

  return marked;
}

function getMarkedDatesFromCrewLeave(
  leave: CrewLeaveCalendarEntry[],
  windowStart: string,
  windowEnd: string
): MarkedDates {
  const marked: MarkedDates = {};
  const seen: Record<string, Set<string>> = {};

  leave.forEach((entry) => {
    const color = CREW_LEAVE_COLORS[entry.leaveType];
    const start = parseLocalDate(entry.startDate < windowStart ? windowStart : entry.startDate);
    const end = parseLocalDate(entry.endDate > windowEnd ? windowEnd : entry.endDate);
    for (let date = new Date(start); date <= end; date.setDate(date.getDate() + 1)) {
      const key = toYYYYMMDD(date);
      if (!seen[key]) seen[key] = new Set();
      if (seen[key].has(color)) continue;
      seen[key].add(color);
      if (!(marked as any)[key]) (marked as any)[key] = { periods: [] };
      (marked as any)[key].periods.push({ startingDay: true, endingDay: true, color });
    }
  });

  return marked;
}

const DEPARTMENTS: Department[] = ['BRIDGE', 'ENGINEERING', 'EXTERIOR', 'INTERIOR', 'GALLEY'];

type QuickAccessItem = {
  key: string;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  nav: string;
};

const HOME_CATEGORIES = [
  { key: 'tasks', label: 'Tasks', icon: 'checkbox-outline', nav: 'Tasks' },
  { key: 'shipyard', label: 'Shipyard List', icon: 'construct-outline', nav: 'YardPeriodJobs' },
  { key: 'shopping', label: 'Shopping', icon: 'cart-outline', nav: 'ShoppingListCategory' },
  { key: 'inventory', label: 'Inventory', icon: 'cube-outline', nav: 'Inventory' },
  { key: 'notepad', label: 'Notepad', icon: 'document-text-outline', nav: 'Notepad' },
  {
    key: 'safety',
    label: 'Vessel & Crew Safety',
    icon: 'help-buoy-outline',
    nav: 'VesselCrewSafety',
  },
] satisfies QuickAccessItem[];

/** Trips calendar accent – ocean teal */
const CALENDAR_ACCENT = '#0d9488';

const WELCOME_POPUP_STORAGE_KEY = 'has_seen_welcome_popup';

const TRIP_TYPE_LABELS: Record<string, string> = {
  GUEST: 'Guest',
  BOSS: 'Boss',
  DELIVERY: 'Delivery',
};

export const HomeScreen = ({ navigation, route }: any) => {
  const { mode } = useAccessMode();
  const { user } = useAuthStore();
  const themeColors = useThemeColors();
  const [vesselName, setVesselName] = useScreenState<string | null>('vesselName', null);
  const [bannerCacheBust, setBannerCacheBust] = useState<number | null>(null);
  const [bannerLoadFailed, setBannerLoadFailed] = useState(false);
  const [trips, setTrips] = useScreenState<Trip[]>('trips', []);
  const [yardJobs, setYardJobs] = useScreenState<YardPeriodJob[]>('yardJobs', []);
  const initialCrewLeaveWindow = getCrewLeaveMonthRange(
    new Date().getFullYear(),
    new Date().getMonth() + 1
  );
  const [crewLeave, setCrewLeave] = useScreenState<CrewLeaveCalendarEntry[]>('crewLeave', []);
  const [crewLeaveWindow, setCrewLeaveWindow] = useScreenState(
    'crewLeaveWindow',
    initialCrewLeaveWindow
  );
  const crewLeaveWindowRef = useRef(crewLeaveWindow);
  const crewLeaveRequestIdRef = useRef(0);
  const [tripsLoading, setTripsLoading] = useScreenState('tripsLoading', true);
  const [calendarMode, setCalendarMode] = useState<'trips' | 'yardPeriod' | 'crewLeave'>('trips');
  const [showWelcomeModal, setShowWelcomeModal] = useState(false);
  const crewInviteRequested = mode === 'paid' && route?.params?.crewInvite === 'ready';
  const crewWelcome = useCrewInviteWelcome(crewInviteRequested);
  const showCrewWelcome = crewInviteRequested && crewWelcome.status !== 'ineligible';

  const vesselId = user?.vesselId ?? null;
  const vesselDetails = useHomeVesselName(vesselId, setVesselName);
  const hasVessel = !!vesselId;
  const isCaptain = user?.role === 'CAPTAIN_MOV';
  const isCaptainLike = isCaptain;
  const { reminder: trialReminder, dismiss: dismissTrialReminder } = useTrialBillingReminder({
    enabled:
      mode === 'paid' && Platform.OS === 'web' && paddleCheckoutEnabled && !showWelcomeModal && !showCrewWelcome,
    userId: user?.id ?? null,
    vesselId,
    role: user?.role ?? null,
  });
  const { colors: tripColors, load: loadColors } = useVesselTripColors(vesselId);
  const overrides = useDepartmentColorStore((s) => s.overrides);
  const typeColorMap = tripColors
    ? getTripTypeColorMap(tripColors)
    : getTripTypeColorMap(DEFAULT_COLORS);
  const getDeptColor = (dept: string) => getDepartmentColor(dept, overrides);

  const markedDatesTrips = getMarkedDatesFromTrips(trips, typeColorMap);
  const markedDatesYardPeriod = getMarkedDatesFromYardJobs(
    getActiveYardJobs(yardJobs),
    getDeptColor
  );
  const markedDatesCrewLeave = getMarkedDatesFromCrewLeave(
    crewLeave,
    crewLeaveWindow.startDate,
    crewLeaveWindow.endDate
  );
  const markedDates =
    calendarMode === 'trips'
      ? markedDatesTrips
      : calendarMode === 'yardPeriod'
        ? markedDatesYardPeriod
        : markedDatesCrewLeave;

  const loadCrewLeaveWindow = useCallback(
    async (window: { startDate: string; endDate: string }) => {
      if (!vesselId) return;
      crewLeaveWindowRef.current = window;
      setCrewLeaveWindow(window);
      const requestId = ++crewLeaveRequestIdRef.current;
      try {
        const leave = await crewLeaveService.getCalendarInRange(
          vesselId,
          window.startDate,
          window.endDate
        );
        if (requestId === crewLeaveRequestIdRef.current) setCrewLeave(leave);
      } catch (error) {
        console.error('Load crew leave calendar error:', error);
      }
    },
    [setCrewLeave, setCrewLeaveWindow, vesselId]
  );

  const loadTrips = useCallback(async () => {
    if (!vesselId) return;
    try {
      await Promise.all([
        tripsService
          .getTripsByVessel(vesselId)
          .then(setTrips)
          .finally(() => setTripsLoading(false)),
        yardJobsService.getByVessel(vesselId).then(setYardJobs),
        loadColors(),
        loadCrewLeaveWindow(crewLeaveWindowRef.current),
      ]);
    } catch (e) {
      console.error('Load trips error:', e);
    } finally {
      setTripsLoading(false);
    }
  }, [vesselId, loadColors, loadCrewLeaveWindow, setTrips, setYardJobs, setTripsLoading]);

  useFocusEffect(
    useCallback(() => {
      if (hasVessel) loadTrips();
      return tripsService.subscribe(() => {
        if (hasVessel) void loadTrips();
      });
    }, [hasVessel, loadTrips])
  );

  useFocusEffect(
    useCallback(() => {
      if (!user?.vesselId) return;
      setBannerCacheBust(vesselService.getBannerVersion(user.vesselId));
    }, [user?.vesselId])
  );

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      (async () => {
        if (!hasVessel || !isCaptainLike) return;
        try {
          const seen = await AsyncStorage.getItem(
            `${WELCOME_POPUP_STORAGE_KEY}:${user?.id}:${vesselId}`
          );
          if (!cancelled && seen !== 'true') {
            setShowWelcomeModal(true);
          }
        } catch {
          /* ignore */
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [hasVessel, isCaptainLike, user?.id, vesselId])
  );

  const dismissWelcomeModal = useCallback(async () => {
    try {
      await AsyncStorage.setItem(`${WELCOME_POPUP_STORAGE_KEY}:${user?.id}:${vesselId}`, 'true');
    } catch {
      /* still close */
    }
    setShowWelcomeModal(false);
  }, [user?.id, vesselId]);

  const dismissCrewWelcome = async () => {
    await dismissWelcomeModal();
    navigation.setParams({ crewInvite: undefined });
  };

  useEffect(() => {
    setBannerLoadFailed(false);
  }, [vesselId, bannerCacheBust]);

  const bannerImageUrl = vesselId
    ? vesselService.getBannerPublicUrl(vesselId, bannerCacheBust ?? undefined)
    : null;

  const cachedBanner = useOfflineImage(bannerImageUrl);

  return (
    <>
      <Modal
        visible={showCrewWelcome || showWelcomeModal || !!trialReminder}
        transparent
        animationType="fade"
        onRequestClose={
          showCrewWelcome
            ? dismissCrewWelcome
            : showWelcomeModal
              ? dismissWelcomeModal
              : dismissTrialReminder
        }
      >
        <View style={styles.welcomeModalBackdrop}>
          <View style={[styles.welcomeModalCard, { backgroundColor: themeColors.surface }]}>
            {showCrewWelcome ? (
              <>
                <Text style={[styles.welcomeModalTitle, { color: themeColors.textPrimary }]}>
                  {crewWelcome.status === 'ready'
                    ? 'Congratulations!'
                    : 'Confirming your vessel access'}
                </Text>
                <Text style={[styles.welcomeModalMessage, { color: themeColors.textSecondary }]}>
                  {crewWelcome.status === 'ready'
                    ? 'You can now invite your crew onboard your vessel!'
                    : crewWelcome.status === 'checking'
                      ? 'Checking your trial or subscription securely…'
                      : 'We could not confirm your vessel access just now. Please retry. No payment has been started.'}
                </Text>
                {crewWelcome.status === 'ready' ? (
                  <Button
                    title="View Invite Code"
                    fullWidth
                    onPress={async () => {
                      await dismissCrewWelcome();
                      navigation.navigate('VesselSettings', { section: 'invite-code' });
                    }}
                  />
                ) : crewWelcome.status === 'unavailable' ? (
                  <Button title="Retry" fullWidth onPress={crewWelcome.retry} />
                ) : null}
                <Button
                  title="Continue to Home"
                  variant="outline"
                  fullWidth
                  style={{ marginTop: SPACING.sm }}
                  onPress={dismissCrewWelcome}
                />
              </>
            ) : showWelcomeModal ? (
              <>
                <Text style={[styles.welcomeModalTitle, { color: themeColors.textPrimary }]}>
                  Welcome to Nautical Ops!
                </Text>
                <Text style={[styles.welcomeModalMessage, { color: themeColors.textSecondary }]}>
                  {
                    mode === 'free' ? 'Your vessel is ready. Share the invite code in Vessel Settings to bring your crew onboard.' : mode === 'unknown' ? 'Your vessel is ready. Continue to Home to get started.' : 'Your vessel is ready. Continue to explore Nautical Ops, or see the vessel plans to activate your subscription and invite your crew.'
                  }
                </Text>
                <Button
                  title="Continue"
                  onPress={dismissWelcomeModal}
                  variant="outline"
                  fullWidth
                />
                {mode !== 'unknown' && <Button
                  title={mode === 'free' ? 'View Invite Code' : 'See Plans'}
                  onPress={async () => {
                    await dismissWelcomeModal();
                    if (mode === 'free') navigation.navigate('VesselSettings', { section: 'invite-code' });
                    else navigation.navigate('VesselPlans');
                  }}
                  variant="primary"
                  fullWidth
                  style={{ marginTop: SPACING.sm }}
                />}
              </>
            ) : trialReminder ? (
              <>
                <Text style={[styles.welcomeModalTitle, { color: themeColors.textPrimary }]}>
                  {trialReminder.daysRemaining} {trialReminder.daysRemaining === 1 ? 'day' : 'days'}{' '}
                  left of your free trial
                </Text>
                <Text style={[styles.welcomeModalMessage, { color: themeColors.textSecondary }]}>
                  Your free trial ends on {new Date(trialReminder.endsAt).toLocaleDateString()}.{' '}
                  Review your plan and set up billing when you’re ready. Adding payment details
                  won’t end your trial early—you won’t be charged before it ends.
                </Text>
                <Button
                  title="Continue"
                  onPress={dismissTrialReminder}
                  variant="outline"
                  fullWidth
                />
                <Button
                  title="See Plans"
                  onPress={() => {
                    dismissTrialReminder();
                    navigation.navigate('VesselPlans');
                  }}
                  variant="primary"
                  fullWidth
                  style={{ marginTop: SPACING.sm }}
                />
              </>
            ) : null}
          </View>
        </View>
      </Modal>
      <ScrollView
        style={[styles.container, { backgroundColor: themeColors.background }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.content}>
          {/* Vessel banner */}
          {hasVessel && (
            <View
              style={[
                styles.bannerWrap,
                Platform.OS === 'web' && styles.webBannerWrap,
                {
                  backgroundColor: themeColors.surface,
                  borderColor: themeColors.border,
                },
              ]}
            >
              <VesselBanner
                name={vesselName || ''}
                source={
                  cachedBanner || (!bannerLoadFailed && bannerImageUrl)
                    ? { uri: cachedBanner || bannerImageUrl! }
                    : DEFAULT_BANNER_IMAGE
                }
                onError={() => {
                  if (bannerImageUrl) setBannerLoadFailed(true);
                }}
              />
              {vesselDetails.unavailable && !vesselName && (
                <Text
                  accessibilityLiveRegion="polite"
                  style={{ padding: SPACING.sm, color: themeColors.textSecondary }}
                >
                  Vessel details are temporarily unavailable. Reconnect or refresh to retry.
                </Text>
              )}
            </View>
          )}

          {!hasVessel && (
            <View style={[styles.noVesselCard, { backgroundColor: themeColors.surface }]}>
              <Text style={styles.noVesselIcon}>⚓</Text>
              <Text style={[styles.noVesselTitle, { color: themeColors.textPrimary }]}>
                You're not part of a vessel yet
              </Text>
              <Text style={[styles.noVesselText, { color: themeColors.textSecondary }]}>
                Join with an invite code to get started.
              </Text>
              <Button
                title="Join Vessel"
                onPress={() => navigation.navigate('JoinVessel')}
                variant="primary"
                shape="pill"
                fullWidth
              />
            </View>
          )}

          {hasVessel && (
            <>
              <View
                style={[
                  styles.tripsCalendarCard,
                  { backgroundColor: themeColors.surface, borderColor: themeColors.surfaceAlt },
                ]}
              >
                <View style={styles.tripsCalendarHeader}>
                  <View style={styles.calendarModeRow}>
                    <TouchableOpacity
                      style={[
                        styles.calendarModeBtn,
                        {
                          borderColor:
                            calendarMode === 'trips' ? COLORS.primary : themeColors.surfaceAlt,
                          backgroundColor: themeColors.surface,
                        },
                      ]}
                      onPress={() => setCalendarMode('trips')}
                      activeOpacity={0.8}
                    >
                      <Text style={[styles.calendarModeBtnText, { color: COLORS.primary }]}>
                        Trips
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[
                        styles.calendarModeBtn,
                        {
                          borderColor:
                            calendarMode === 'yardPeriod' ? COLORS.primary : themeColors.surfaceAlt,
                          backgroundColor: themeColors.surface,
                        },
                      ]}
                      onPress={() => setCalendarMode('yardPeriod')}
                      activeOpacity={0.8}
                    >
                      <Text style={[styles.calendarModeBtnText, { color: COLORS.primary }]}>
                        Yard Period
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[
                        styles.calendarModeBtn,
                        {
                          borderColor:
                            calendarMode === 'crewLeave' ? COLORS.primary : themeColors.surfaceAlt,
                          backgroundColor: themeColors.surface,
                        },
                      ]}
                      onPress={() => setCalendarMode('crewLeave')}
                      activeOpacity={0.8}
                    >
                      <Text style={[styles.calendarModeBtnText, { color: COLORS.primary }]}>
                        Crew Leave
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
                <View style={styles.tripsCalendarBody}>
                  {tripsLoading ? (
                    <ActivityIndicator
                      size="small"
                      color={CALENDAR_ACCENT}
                      style={styles.tripsLoader}
                    />
                  ) : (
                    <Calendar
                      key={themeColors.isDark ? 'dark' : 'light'}
                      current={toYYYYMMDD(new Date())}
                      markedDates={markedDates}
                      markingType="multi-period"
                      onMonthChange={({ year, month }) => {
                        void loadCrewLeaveWindow(getCrewLeaveMonthRange(year, month));
                      }}
                      theme={{
                        backgroundColor: 'transparent',
                        calendarBackground: 'transparent',
                        textSectionTitleColor: themeColors.isDark ? COLORS.white : COLORS.black,
                        selectedDayBackgroundColor: CALENDAR_ACCENT,
                        selectedDayTextColor: COLORS.white,
                        todayTextColor: themeColors.isDark ? COLORS.white : COLORS.black,
                        dayTextColor: themeColors.isDark ? COLORS.white : COLORS.black,
                        textDisabledColor: themeColors.isDark ? COLORS.white : COLORS.black,
                        arrowColor: themeColors.isDark ? COLORS.white : COLORS.black,
                        monthTextColor: themeColors.isDark ? COLORS.white : COLORS.black,
                        textDayHeaderFontSize: 11,
                        textMonthFontSize: 16,
                        textDayFontSize: 14,
                      }}
                      hideExtraDays
                      hideArrows={false}
                      style={styles.tripsCalendarInner}
                    />
                  )}
                </View>
                <View style={[styles.tripsLegend, { borderTopColor: themeColors.surfaceAlt }]}>
                  {calendarMode === 'trips'
                    ? (Object.entries(TRIP_TYPE_LABELS) as [string, string][]).map(
                        ([type, label]) => (
                          <View key={type} style={styles.tripsLegendItem}>
                            <View
                              style={[
                                styles.tripsLegendDot,
                                { backgroundColor: typeColorMap[type] ?? COLORS.primary },
                              ]}
                            />
                            <Text
                              style={[
                                styles.tripsLegendLabel,
                                { color: themeColors.textSecondary },
                              ]}
                            >
                              {label}
                            </Text>
                          </View>
                        )
                      )
                    : calendarMode === 'yardPeriod'
                      ? DEPARTMENTS.map((dept) => (
                          <View key={dept} style={styles.tripsLegendItem}>
                            <View
                              style={[
                                styles.tripsLegendDot,
                                { backgroundColor: getDepartmentColor(dept, overrides) },
                              ]}
                            />
                            <Text
                              style={[
                                styles.tripsLegendLabel,
                                { color: themeColors.textSecondary },
                              ]}
                            >
                              {dept.charAt(0) + dept.slice(1).toLowerCase()}
                            </Text>
                          </View>
                        ))
                      : CREW_LEAVE_TYPES.map((type) => (
                          <View key={type} style={styles.tripsLegendItem}>
                            <View
                              style={[
                                styles.tripsLegendDot,
                                { backgroundColor: CREW_LEAVE_COLORS[type] },
                              ]}
                            />
                            <Text
                              style={[
                                styles.tripsLegendLabel,
                                { color: themeColors.textSecondary },
                              ]}
                            >
                              {CREW_LEAVE_SHORT_LABELS[type]}
                            </Text>
                          </View>
                        ))}
                </View>
                <TouchableOpacity
                  style={[
                    styles.seeTripsButton,
                    {
                      backgroundColor: COLORS.primary,
                      borderTopColor: COLORS.primary,
                    },
                  ]}
                  onPress={() =>
                    navigation.navigate(
                      calendarMode === 'trips'
                        ? 'UpcomingTrips'
                        : calendarMode === 'yardPeriod'
                          ? 'YardPeriodJobs'
                          : 'CrewLeave'
                    )
                  }
                  activeOpacity={0.8}
                >
                  <Text style={[styles.seeTripsButtonText, { color: COLORS.white }]}>
                    {calendarMode === 'trips'
                      ? 'See trips'
                      : calendarMode === 'yardPeriod'
                        ? 'See Shipyard List'
                        : 'See crew leave'}
                  </Text>
                  <Text style={[styles.seeTripsArrow, { color: COLORS.white }]}>›</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Text style={[styles.sectionTitle, { color: themeColors.accent }]}>
                    Quick Access
                  </Text>
                </View>
                <View style={styles.quickAccessStack}>
                  {HOME_CATEGORIES.map((cat) => (
                    <TouchableOpacity
                      key={cat.key}
                      style={[
                        styles.quickAccessCard,
                        {
                          backgroundColor: themeColors.surface,
                          borderColor: themeColors.border,
                        },
                      ]}
                      onPress={() => navigation.navigate(cat.nav)}
                      activeOpacity={0.8}
                    >
                      <View
                        style={[
                          styles.quickAccessCardIcon,
                          { backgroundColor: themeColors.accentSoft },
                        ]}
                      >
                        <Ionicons name={cat.icon} size={24} color={themeColors.accent} />
                      </View>
                      <Text
                        style={[styles.quickAccessCardLabel, { color: themeColors.textPrimary }]}
                      >
                        {cat.label}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            </>
          )}
        </View>
      </ScrollView>
    </>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: {
    padding: SPACING.xl,
    paddingTop: SPACING.xl + SPACING.xl,
    paddingBottom: SIZES.bottomScrollPadding,
  },
  vesselName: {
    fontSize: FONTS.lg,
    fontWeight: '700',
    letterSpacing: -0.3,
    textAlign: 'center',
  },
  webBannerWrap: {
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
  },
  bannerWrap: {
    marginBottom: SPACING.lg,
    overflow: 'hidden',
    borderRadius: 22,
    borderWidth: 1,
    ...SHADOWS.lg,
  },
  noVesselCard: {
    padding: SPACING.xl,
    borderRadius: BORDER_RADIUS.lg,
    marginBottom: SPACING.xl,
    alignItems: 'center',
    ...SHADOWS.md,
  },
  noVesselIcon: { fontSize: 48, marginBottom: SPACING.md },
  noVesselTitle: {
    fontSize: FONTS.xl,
    fontWeight: '700',
    marginBottom: SPACING.sm,
    textAlign: 'center',
  },
  noVesselText: {
    fontSize: FONTS.base,
    textAlign: 'center',
    marginBottom: SPACING.lg,
    lineHeight: 22,
  },
  tripsCalendarCard: {
    borderRadius: 16,
    marginBottom: SPACING.xl,
    borderWidth: 1,
    ...SHADOWS.lg,
  },
  tripsCalendarHeader: {
    paddingHorizontal: SPACING.lg,
    paddingTop: SPACING.lg,
    paddingBottom: SPACING.sm,
  },
  calendarModeRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginBottom: SPACING.sm,
  },
  calendarModeBtn: {
    flex: 1,
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.xs,
    borderRadius: BORDER_RADIUS.md,
    borderWidth: 1,
  },
  calendarModeBtnText: {
    fontSize: FONTS.sm,
    fontWeight: '600',
    textAlign: 'center',
  },
  tripsCalendarTitle: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  tripsCalendarBody: {
    paddingHorizontal: SPACING.sm,
    paddingBottom: SPACING.sm,
  },
  tripsLegend: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    alignItems: 'center',
    gap: SPACING.md,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
    borderTopWidth: 1,
  },
  tripsLegendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
  },
  tripsLegendDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  tripsLegendLabel: {
    fontSize: FONTS.xs,
    fontWeight: '500',
  },
  tripsLoader: {
    paddingVertical: SPACING.xl * 2,
  },
  tripsCalendarInner: {
    backgroundColor: 'transparent',
  },
  seeTripsButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.lg,
    borderTopWidth: 1,
    borderRadius: BORDER_RADIUS.md,
    marginHorizontal: SPACING.md,
    marginBottom: SPACING.md,
    gap: SPACING.sm,
  },
  seeTripsButtonText: {
    fontSize: FONTS.base,
    fontWeight: '600',
    letterSpacing: 0.5,
  },
  seeTripsArrow: {
    fontSize: 20,
    fontWeight: '300',
  },
  section: { marginBottom: SPACING.xl },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: SPACING.md,
  },
  sectionTitle: {
    fontSize: FONTS.xs,
    fontWeight: '600',
    color: COLORS.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
  quickAccessStack: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.md,
  },
  quickAccessCard: {
    width: '47.5%',
    minHeight: 128,
    justifyContent: 'space-between',
    padding: SPACING.md,
    borderRadius: BORDER_RADIUS.lg,
    borderWidth: 1,
  },
  quickAccessCardIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickAccessCardLabel: { fontSize: FONTS.base, fontWeight: '700', lineHeight: 21 },
  categoryTile: {
    width: CATEGORY_SIZE,
    height: CATEGORY_SIZE,
    borderRadius: BORDER_RADIUS.lg,
    overflow: 'hidden',
  },
  categoryImage: {
    flex: 1,
    justifyContent: 'flex-end',
    padding: SPACING.sm,
  },
  categoryImageStyle: { borderRadius: BORDER_RADIUS.lg },
  categoryOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(0,0,0,0.3)',
    borderRadius: BORDER_RADIUS.lg,
  },
  categoryFallback: { alignItems: 'center', justifyContent: 'center' },
  categoryIcon: { fontSize: 32, marginBottom: 4 },
  categoryLabel: {
    fontSize: FONTS.xs,
    fontWeight: '700',
    color: COLORS.white,
    zIndex: 1,
  },
  shortcutCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: SPACING.lg,
    borderRadius: BORDER_RADIUS.lg,
    marginBottom: SPACING.md,
    ...SHADOWS.sm,
  },
  shortcutIcon: { fontSize: FONTS['2xl'], marginRight: SPACING.lg },
  shortcutLabel: { fontSize: FONTS.lg, fontWeight: '600', flex: 1 },
  welcomeModalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: SPACING.xl,
  },
  welcomeModalCard: {
    width: '100%',
    maxWidth: 400,
    borderRadius: BORDER_RADIUS.lg,
    padding: SPACING.xl,
    ...SHADOWS.sm,
  },
  welcomeModalTitle: {
    fontSize: FONTS.xl,
    fontWeight: '700',
    marginBottom: SPACING.md,
    textAlign: 'center',
  },
  welcomeModalMessage: {
    fontSize: FONTS.sm,
    lineHeight: 22,
    marginBottom: SPACING.lg,
    textAlign: 'left',
  },
});
