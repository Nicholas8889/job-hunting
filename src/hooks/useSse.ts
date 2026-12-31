import { useEffect, useRef } from 'react';
import type { SseEventMessage } from '@shared/types';

export type LiveSyncMode = 'sse' | 'poll';

export function useSse(
  onEvent: (event: SseEventMessage) => void,
  enabled = true,
  onModeChange?: (mode: LiveSyncMode) => void
) {
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;
  const modeRef = useRef(onModeChange);
  modeRef.current = onModeChange;

  useEffect(() => {
    if (!enabled) return;

    let source: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let cancelled = false;
    let switchedToPoll = false;

    const closeSource = () => {
      if (source) {
        source.close();
        source = null;
      }
    };

    const connect = () => {
      if (cancelled || switchedToPoll) return;
      source = new EventSource('/api/events', { withCredentials: true });

      const handleData = (raw: MessageEvent) => {
        try {
          const parsed = JSON.parse(raw.data) as SseEventMessage;
          handlerRef.current(parsed);
        } catch {
          // ignore malformed event payload
        }
      };

      const handleMode = (raw: MessageEvent) => {
        try {
          const parsed = JSON.parse(raw.data) as { mode?: string };
          if (parsed.mode === 'poll') {
            switchedToPoll = true;
            if (reconnectTimer != null) {
              window.clearTimeout(reconnectTimer);
              reconnectTimer = null;
            }
            closeSource();
            modeRef.current?.('poll');
          }
        } catch {
          // ignore malformed mode payload
        }
      };

      source.addEventListener('mode', handleMode);
      source.onmessage = handleData;
      const names = [
        'connected',
        'application:created',
        'application:updated',
        'documents:updated',
        'iterate:completed',
        'contacts:updated',
        'followup:updated',
        'email:updated',
        'activity:added',
        'onboarding:updated',
        'companion:updated',
      ];
      for (const name of names) {
        source.addEventListener(name, handleData);
      }

      source.onerror = () => {
        closeSource();
        if (!cancelled && !switchedToPoll) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer != null) window.clearTimeout(reconnectTimer);
      closeSource();
    };
  }, [enabled]);
}
