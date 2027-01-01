// A short message that fades by itself. It blocks nothing, and a screen reader says it.
import { NavigationContext } from '@react-navigation/native';
import { useCallback, useContext, useEffect, useState, useSyncExternalStore, type ReactElement } from 'react';
import { AccessibilityInfo, Animated, Platform, StyleSheet, Text as RNText, View } from 'react-native';
import { spacing, type, useTheme } from './theme';

const FADE = 200;

type Toast = { id: number; message: string; leaving: boolean };

let shown: Toast | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let count = 0;
const listeners = new Set<() => void>();

/**
 * In a browser nothing is announced by itself: a region that was there before the words were put in it
 * is what a screen reader watches. It is made as the app loads, and is not seen.
 */
const live = Platform.OS === 'web' && typeof document !== 'undefined' ? document.createElement('div') : undefined;
if (live) {
  live.setAttribute('role', 'status');
  live.setAttribute('aria-live', 'polite');
  live.style.cssText = 'position:fixed;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap';
  document.body.appendChild(live);
}

function put(next: Toast | undefined): void {
  if (live) live.textContent = next?.message ?? '';
  shown = next;
  for (const listener of listeners) listener();
}

/** The newest message replaces any that is up. It stays longer the longer it is. */
export function showToast(message: string): void {
  clearTimeout(timer);
  const toast = { id: ++count, message, leaving: false };
  put(toast);
  AccessibilityInfo.announceForAccessibility(message);
  timer = setTimeout(
    () => {
      put({ ...toast, leaving: true });
      timer = setTimeout(() => put(undefined), FADE);
    },
    Math.min(8000, 2500 + message.length * 50),
  );
}

export function dismissToast(): void {
  clearTimeout(timer);
  put(undefined);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/**
 * The screen on show draws it, so one said on the way back is there on arrival. At the top, where
 * the keyboard of a form that stays on screen does not cover it.
 */
function useOnShow(): boolean {
  const navigation = useContext(NavigationContext);
  const watch = useCallback(
    (change: () => void) => {
      const focus = navigation?.addListener('focus', change);
      const blur = navigation?.addListener('blur', change);
      return () => {
        focus?.();
        blur?.();
      };
    },
    [navigation],
  );
  return useSyncExternalStore(watch, () => navigation?.isFocused() ?? true);
}

export function ToastView(): ReactElement | null {
  const toast = useSyncExternalStore(subscribe, () => shown);
  const onShow = useOnShow();
  return toast && onShow ? <Bubble key={toast.id} toast={toast} /> : null;
}

function Bubble({ toast }: { toast: Toast }) {
  const { colors, shape } = useTheme();
  const [opacity] = useState(() => new Animated.Value(0));
  useEffect(() => {
    const fade = Animated.timing(opacity, { toValue: toast.leaving ? 0 : 1, duration: FADE, useNativeDriver: Platform.OS !== 'web' });
    fade.start();
    return () => fade.stop();
  }, [opacity, toast.leaving]);
  return (
    <View pointerEvents="none" style={styles.place}>
      <Animated.View style={[styles.bubble, { backgroundColor: colors.text, borderRadius: Math.min(shape.button, 24), opacity }]}>
        <RNText style={[type.body, styles.text, { color: colors.background }]}>{toast.message}</RNText>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  place: { position: 'absolute', left: spacing.lg, right: spacing.lg, top: spacing.sm, alignItems: 'center' },
  bubble: { maxWidth: 480, paddingHorizontal: spacing.xl, paddingVertical: spacing.md, boxShadow: '0px 8px 24px rgba(0, 0, 0, 0.18)' },
  text: { textAlign: 'center', fontWeight: '600' },
});
