import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';

import { listNotifications } from '@argaman/api-client';
import { useSession } from '@argaman/mobile-core';

/*
 * The unread count, read once per surface mount and again when the drawer
 * opens, not per screen: the count is a hint, not a live socket. Since the
 * header's bell left (round 2c item 13) the count is worn by the drawer's
 * "התראות" row — every surface has an inbox screen, the field's included
 * (`/field/notifications`).
 */
const UnreadContext = createContext<{ unread: number; refresh: () => void }>({
  unread: 0,
  refresh: () => undefined,
});

export function UnreadProvider({ children }: { children: ReactNode }) {
  const { api, actor } = useSession();
  const [unread, setUnread] = useState(0);

  const refresh = useCallback(() => {
    if (actor === null) return;
    listNotifications(api, { limit: 1 })
      .then((result) => {
        setUnread(result.unread_count ?? 0);
      })
      .catch(() => {
        // A count that cannot be read is a count of nothing, not an error.
        setUnread(0);
      });
  }, [api, actor]);

  useEffect(refresh, [refresh]);

  const value = useMemo(() => ({ unread, refresh }), [unread, refresh]);
  return <UnreadContext.Provider value={value}>{children}</UnreadContext.Provider>;
}

export function useUnread() {
  return useContext(UnreadContext);
}
