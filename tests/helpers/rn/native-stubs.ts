import { createElement } from 'react';

import { createMemoryStore } from '@argaman/offline-core';
import type { LocalStore } from '@argaman/offline-core';

/**
 * The native modules a field screen touches, under Node (round 2a item 0).
 *
 * One file, aliased for each module in vitest.config.ts's `offline` project:
 * every export any of those modules is imported for lives here, and the
 * test drives the few that matter — the connectivity listener, the route's
 * parameters, the phone's store and the camera — through the exports at the
 * bottom.
 *
 * The state lives on `globalThis`, so a second copy of this module — the
 * alias and a relative import resolving to two spellings of one path on
 * Windows — still drives the same listeners, files and store.
 */

interface PhoneState {
  screen: { params: Record<string, string>; pushed: string[] };
  netListeners: Set<NetListener>;
  connectivity: { online: boolean };
  phoneFiles: Map<string, Uint8Array>;
  phoneStore: { current: LocalStore };
  camera: { nextUri: string };
  secureItems: Map<string, string>;
}
type NetListener = (state: { isConnected: boolean; isInternetReachable: boolean }) => void;
const phone = ((globalThis as { __argamanPhone?: PhoneState }).__argamanPhone ??= {
  screen: { params: {}, pushed: [] },
  netListeners: new Set(),
  connectivity: { online: true },
  phoneFiles: new Map(),
  phoneStore: { current: createMemoryStore() },
  camera: { nextUri: 'file:///cache/after.jpg' },
  secureItems: new Map(),
});

// --- expo-router ------------------------------------------------------------

export const screen = phone.screen;
export const useLocalSearchParams = () => screen.params;
const router = {
  push: (href: unknown) => {
    screen.pushed.push(typeof href === 'string' ? href : JSON.stringify(href));
  },
  replace: (href: unknown) => {
    screen.pushed.push(typeof href === 'string' ? href : JSON.stringify(href));
  },
  back: () => undefined,
  canGoBack: () => true,
};
export const useRouter = () => router;
export { router };
export const Link = (props: { children?: unknown }) =>
  createElement('Link', props, props.children as never);
export const Stack = Object.assign(() => null, { Screen: () => null });
export const Tabs = Object.assign(() => null, { Screen: () => null });
export const Redirect = () => null;
export const useFocusEffect = () => undefined;
export const usePathname = () => '/field';
export const useSegments = () => ['field'];

// --- @react-native-community/netinfo ----------------------------------------

const netListeners = phone.netListeners;
export const connectivity = phone.connectivity;
const NetInfo = {
  addEventListener: (listener: NetListener) => {
    netListeners.add(listener);
    listener({ isConnected: connectivity.online, isInternetReachable: connectivity.online });
    return () => {
      netListeners.delete(listener);
    };
  },
  fetch: () =>
    Promise.resolve({ isConnected: connectivity.online, isInternetReachable: connectivity.online }),
};
/** Airplane mode on or off, as the phone's connectivity listener reports it. */
export function setConnectivity(online: boolean): void {
  connectivity.online = online;
  for (const listener of netListeners) {
    listener({ isConnected: online, isInternetReachable: online });
  }
}
export default NetInfo;

// --- expo-file-system -------------------------------------------------------

/** The bytes of every photo "on the phone", by its local path. */
export const phoneFiles = phone.phoneFiles;
export class File {
  constructor(public readonly uri: string) {}
  bytes(): Uint8Array {
    return phoneFiles.get(this.uri) ?? new Uint8Array();
  }
  get exists(): boolean {
    return phoneFiles.has(this.uri);
  }
  get size(): number {
    return this.bytes().length;
  }
}
export const Paths = { cache: { uri: 'file:///cache' }, document: { uri: 'file:///documents' } };

// --- @/lib/sqlite-store (the phone's encrypted store) -----------------------

/** The phone's store: memory standing in for SQLCipher, one per test. */
export const phoneStore = phone.phoneStore;
export function openOfflineStore(owner: string) {
  return Promise.resolve({
    store: phoneStore.current,
    ownerAuthUserId: owner,
    degraded: false,
    degradedReason: null,
    close: () => Promise.resolve(),
  });
}
export const ownerRegistry = {
  list: () => Promise.resolve([] as string[]),
  remember: () => Promise.resolve(),
  forget: () => Promise.resolve(),
};
export const removeOfflineDatabase = () => Promise.resolve();
export const openSealedStore = () => Promise.reject(new Error('no other owners in a test'));

// --- @/lib/photos (the camera) ----------------------------------------------

/** What the camera "shot" next; the test writes the bytes into `phoneFiles`. */
export const camera = phone.camera;
export const capturePhoto = () =>
  Promise.resolve({ kind: 'captured' as const, uri: camera.nextUri });
export const preparePhoto = (uri: string) =>
  Promise.resolve({ uri, sizeBytes: phoneFiles.get(uri)?.length ?? 0, mimeType: 'image/jpeg' });

// --- lucide-react-native, @react-native-community/datetimepicker ------------

// Every icon the app imports (a missing one would render as undefined).
const icon = () => null;
export const Bell = icon;
export const Camera = icon;
export const Check = icon;
export const ChevronDown = icon;
export const ChevronLeft = icon;
export const ChevronRight = icon;
export const ChevronUp = icon;
export const CircleCheck = icon;
export const CreditCard = icon;
export const Eye = icon;
export const EyeOff = icon;
export const HardHat = icon;
export const House = icon;
export const Lock = icon;
export const LogOut = icon;
export const MapPin = icon;
export const Menu = icon;
export const MessageCircle = icon;
export const Phone = icon;
export const Search = icon;
export const Settings = icon;
export const TrendingUp = icon;
export const TriangleAlert = icon;
export const UserRound = icon;
export const Users = icon;
export const Wrench = icon;
export const X = icon;
export const DateTimePickerAndroid = { open: () => undefined, dismiss: () => undefined };

// --- expo-secure-store, expo-crypto, expo-constants and friends -------------

/** The phone's keychain: what the app keeps there (the team directory, for one). */
export const secureItems = phone.secureItems;
export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = 1;
export const getItemAsync = (key: string) => Promise.resolve(secureItems.get(key) ?? null);
export const setItemAsync = (key: string, value: string) => {
  secureItems.set(key, value);
  return Promise.resolve();
};
export const isAvailableAsync = () => Promise.resolve(true);
export const deleteItemAsync = (key: string) => {
  secureItems.delete(key);
  return Promise.resolve();
};
export const getRandomBytes = (size: number) => new Uint8Array(size).map(() => 7);
export const randomUUID = () => globalThis.crypto.randomUUID();
export const expoConfig = { extra: {} };
export const getPermissionsAsync = () => Promise.resolve({ status: 'granted', canAskAgain: true });
export const requestPermissionsAsync = getPermissionsAsync;
export const SafeAreaProvider = (props: { children?: unknown }) => props.children as never;
export const useSafeAreaInsets = () => ({ top: 0, bottom: 0, left: 0, right: 0 });
