import { createElement } from 'react';
import type { ReactNode } from 'react';

/**
 * React Native, as far as a field screen needs it under Node.
 *
 * The screen tests (tests/offline/field-offline-screens.test.ts, round 2a item
 * 0) render the real screens with react-test-renderer. Each host component
 * here is a named element carrying its props, so a test finds a button by its
 * text and presses it by calling the `onPress` the screen gave it — the same
 * handler a finger would reach. Nothing here draws; nothing here decides.
 */

type Props = Record<string, unknown> & { children?: unknown };

function host(name: string) {
  const component = (props: Props) => createElement(name, props, props.children as ReactNode);
  component.displayName = name;
  return component;
}

export const View = host('View');
export const Text = host('Text');
export const ScrollView = host('ScrollView');
export const TextInput = host('TextInput');
export const Image = host('Image');
export const ActivityIndicator = host('ActivityIndicator');
export const KeyboardAvoidingView = host('KeyboardAvoidingView');
export const SafeAreaView = host('SafeAreaView');
export const Switch = host('Switch');

/** A Pressable's children and style may be functions of the pressed state. */
export const Pressable = (props: Props) => {
  const children =
    typeof props.children === 'function'
      ? (props.children as (state: { pressed: boolean }) => ReactNode)({ pressed: false })
      : (props.children as ReactNode);
  return createElement('Pressable', props, children);
};
export const TouchableOpacity = Pressable;

/** Mounted only while visible, as a native modal is shown only then. */
export const Modal = (props: Props) =>
  props['visible'] === true ? createElement('Modal', props, props.children as ReactNode) : null;

export const FlatList = (
  props: Props & { data?: unknown[]; renderItem?: (info: unknown) => ReactNode },
) =>
  createElement(
    'FlatList',
    props,
    (props.data ?? []).map((item, index) => props.renderItem?.({ item, index })),
  );

export const StyleSheet = {
  create: <T>(styles: T): T => styles,
  flatten: (style: unknown) => style,
  hairlineWidth: 1,
  absoluteFill: {},
  absoluteFillObject: {},
};

export const Platform = {
  OS: 'android' as const,
  select: <T>(choices: { android?: T; default?: T }) => choices.android ?? choices.default,
};

type AppStateListener = (state: string) => void;
// On `globalThis`, as in native-stubs.ts: one set of listeners however many
// copies of this module a path's two spellings load.
const shared = ((
  globalThis as {
    __argamanReactNative?: { openedUrls: string[]; appStateListeners: Set<AppStateListener> };
  }
).__argamanReactNative ??= {
  openedUrls: [],
  appStateListeners: new Set(),
});

/** What `Linking.openURL` was asked, for a test that cares. */
export const openedUrls = shared.openedUrls;
export const Linking = {
  openURL: (url: string) => {
    openedUrls.push(url);
    return Promise.resolve(true);
  },
  canOpenURL: () => Promise.resolve(true),
};

export const Alert = { alert: () => undefined };

const appStateListeners = shared.appStateListeners;
export const AppState = {
  currentState: 'active',
  addEventListener: (_event: string, listener: AppStateListener) => {
    appStateListeners.add(listener);
    return { remove: () => appStateListeners.delete(listener) };
  },
};
/** Brings the app to the front, as a test sees it. */
export function emitAppState(state: string): void {
  for (const listener of appStateListeners) listener(state);
}

export const Keyboard = {
  dismiss: () => undefined,
  addListener: () => ({ remove: () => undefined }),
};
export const Dimensions = { get: () => ({ width: 400, height: 800, scale: 2, fontScale: 1 }) };
export const I18nManager = { isRTL: true, allowRTL: () => undefined, forceRTL: () => undefined };
export const useWindowDimensions = () => ({ width: 400, height: 800, scale: 2, fontScale: 1 });

export const Animated = {
  View,
  Text,
  Value: class {
    constructor(public value: number) {}
    setValue(next: number) {
      this.value = next;
    }
  },
  timing: () => ({ start: (done?: () => void) => done?.() }),
  loop: () => ({ start: () => undefined, stop: () => undefined }),
};
