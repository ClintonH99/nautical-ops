import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { supabase } from '../services/supabase';

type Mode = 'free' | 'paid' | 'unknown';
const Context = createContext({ mode: 'unknown' as Mode, refresh: () => {} });

/** Presentation only. Vessel membership, device access and offline grants are verified separately. */
export function AccessModeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setMode] = useState<Mode>('unknown');
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++version.current;
    let next: Mode = 'unknown';
    try {
      const { data, error } = await supabase.rpc('get_access_mode', {}, { get: true });
      if (!error && (data === 'paid' || data === 'free')) next = data;
    } catch {
      // A failed read keeps payment options hidden.
    }
    if (request === version.current) setMode(next);
  }, []);
  useEffect(() => {
    const check = () => {
      void refresh();
    };
    check();
    const timer = setInterval(check, 60_000);
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => {
      ++version.current;
      clearInterval(timer);
      listener.remove();
    };
  }, [refresh]);
  return <Context.Provider value={{ mode, refresh }}>{children}</Context.Provider>;
}
export const useAccessMode = () => useContext(Context);
