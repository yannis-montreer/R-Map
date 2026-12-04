// entur/graphqlWs.js — tiny client for the graphql-ws protocol
// ("graphql-transport-ws" subprotocol), enough for one long-lived subscription.
//
// Handles: connection_init/ack, subscribe/next/error/complete, ping/pong,
// automatic reconnect with exponential backoff + jitter, and explicit pause/resume.
// Browsers cannot set HTTP headers on a WebSocket, so the client name travels in the
// connection_init payload instead.

import { ET_CLIENT_NAME } from './config.js';

const SUBPROTOCOL = 'graphql-transport-ws';

/**
 * @param {object}   opts
 * @param {string}   opts.url
 * @param {string}   opts.query
 * @param {object}   [opts.variables]
 * @param {function} opts.onNext        (data) => void
 * @param {function} [opts.onStatus]    (status, detail) => void — 'connecting' | 'open' | 'retrying' | 'paused' | 'closed'
 * @param {function} [opts.onConnected] called after every successful (re)subscribe — use it to resync
 * @param {number}   [opts.minBackoffMs=1000]
 * @param {number}   [opts.maxBackoffMs=30000]
 */
export function createSubscription({
  url, query, variables = {}, onNext, onStatus, onConnected,
  minBackoffMs = 1000, maxBackoffMs = 30000,
}) {
  let ws = null;
  let attempt = 0;
  let retryTimer = null;
  let stableTimer = null;
  let wanted = false;          // should we be connected?
  let subId = 0;

  const status = (s, d) => onStatus && onStatus(s, d);

  function connect() {
    clearTimeout(retryTimer);
    if (!wanted || ws) return;
    status('connecting');
    const sock = new WebSocket(url, SUBPROTOCOL);
    ws = sock;
    const id = String(++subId);

    sock.onopen = () => {
      sock.send(JSON.stringify({ type: 'connection_init', payload: { 'ET-Client-Name': ET_CLIENT_NAME } }));
    };

    sock.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      switch (msg.type) {
        case 'connection_ack':
          sock.send(JSON.stringify({ id, type: 'subscribe', payload: { query, variables } }));
          status('open');
          // Only reset the backoff once the connection has stayed up for a while.
          clearTimeout(stableTimer);
          stableTimer = setTimeout(() => { attempt = 0; }, 30000);
          if (onConnected) onConnected();
          break;
        case 'next':
          if (msg.id === id && msg.payload) {
            if (msg.payload.errors) console.warn('[graphql-ws] errors', msg.payload.errors);
            if (msg.payload.data) onNext(msg.payload.data);
          }
          break;
        case 'ping':
          sock.send(JSON.stringify({ type: 'pong' }));
          break;
        case 'error':
          console.warn('[graphql-ws] subscription error', msg.payload);
          sock.close(4400, 'subscription error');
          break;
        case 'complete':
          // Server ended the stream; treat as a drop and reconnect.
          sock.close(1000, 'complete');
          break;
      }
    };

    sock.onclose = (ev) => {
      if (ws === sock) ws = null;
      clearTimeout(stableTimer);
      if (!wanted) { status('paused'); return; }
      const base = Math.min(maxBackoffMs, minBackoffMs * Math.pow(2, attempt++));
      const delay = Math.round(base / 2 + Math.random() * base / 2);
      status('retrying', { code: ev.code, reason: ev.reason, delayMs: delay });
      retryTimer = setTimeout(connect, delay);
    };

    sock.onerror = () => { /* onclose follows and handles the retry */ };
  }

  function start() { wanted = true; connect(); }

  function stop(reason = 'paused') {
    wanted = false;
    clearTimeout(retryTimer);
    clearTimeout(stableTimer);
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: String(subId), type: 'complete' }));
        ws.close(1000, reason);
      } catch { /* ignore */ }
      ws = null;
    }
    status(reason === 'disposed' ? 'closed' : 'paused');
  }

  return { start, stop, get connected() { return !!ws && ws.readyState === WebSocket.OPEN; } };
}
