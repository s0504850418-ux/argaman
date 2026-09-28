import { Linking, Platform } from 'react-native';

import { appleMapsUrl, geoUrl, wazeAppUrl } from '@argaman/client-core';

/**
 * "ניווט" (round 2a item 6): Waze when it is installed, otherwise the
 * phone's own chooser.
 *
 * `openURL` rejects when no application handles the link, which is how an
 * absent Waze is noticed — no `canOpenURL`, which on Android 11 and later
 * answers "no" for any application the manifest did not declare it queries.
 * Resolves false only when not even the fallback opened.
 */
export async function openNavigation(address: string): Promise<boolean> {
  try {
    await Linking.openURL(wazeAppUrl(address));
    return true;
  } catch {
    // Waze is not installed; fall through to the chooser.
  }
  try {
    await Linking.openURL(Platform.OS === 'ios' ? appleMapsUrl(address) : geoUrl(address));
    return true;
  } catch {
    return false;
  }
}
