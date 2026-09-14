import NetInfo from '@react-native-community/netinfo';
import type { NetInfoState } from '@react-native-community/netinfo';

import type { Connectivity } from '@argaman/mobile-core';

/**
 * What "reachable" means on this device.
 *
 * Connected to a network and not known to be cut off from the internet. The
 * second half matters on a technician's phone: a Wi-Fi network with a captive
 * portal is connected and useless, and treating it as online would make the
 * app wait on a request that will never answer instead of opening the day
 * from the cache.
 */
function reachable(state: NetInfoState): boolean {
  return state.isConnected === true && state.isInternetReachable !== false;
}

export const connectivity: Connectivity = {
  isReachable: async () => reachable(await NetInfo.fetch()),
  subscribe: (listener) => NetInfo.addEventListener((state) => listener(reachable(state))),
};
