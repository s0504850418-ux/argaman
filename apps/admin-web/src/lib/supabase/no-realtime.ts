import type { RealtimeClientOptions, WebSocketLikeConstructor } from '@supabase/supabase-js';

/**
 * The web application never subscribes to Supabase Realtime.
 *
 * supabase-js builds its realtime client whenever a client is created, and on
 * Node.js older than 22 — which this repository supports (engines >=20.11) and
 * CI runs — that construction throws "Node.js detected but native WebSocket not
 * found" unless a transport is supplied. Every server-side client here (the
 * middleware, server components, server actions, the auth link route) would
 * fail before reading a cookie. Supplying a transport that is never
 * constructed lets the client be built on any supported Node; if anything ever
 * did try to open a realtime socket, it fails loudly instead of silently.
 */
const UnusedWebSocket = class {
  constructor() {
    throw new Error('Supabase Realtime is not used by the web application.');
  }
} as unknown as WebSocketLikeConstructor;

export const NO_REALTIME: RealtimeClientOptions = { transport: UnusedWebSocket };
