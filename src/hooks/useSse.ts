import { useEffect, useRef } from 'react';
import type { SseEventMessage } from '@shared/types';

export function useSse(onEvent: (event: SseEventMessage) => void, enabled = true) {
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;

  useEffect(() => {
    if (!enabled) return;

    let source: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let cancelled = false;

    const connect = () => {
      if (cancelled) return;
      source = new EventSource('/api/events', { withCredentials: true });

      const handleData = (raw: MessageEvent) => {
        try {
          const parsed = JSON.parse(raw.data) as SseEventMessage;
          handlerRef.current(parsed);
        } catch {
          // ignore malformed event payload
        }
      };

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
      ];
      for (const name of names) {
        source.addEventListener(name, handleData);
      }

      source.onerror = () => {
        if (source) {
          source.close();
          source = null;
        }
        if (!cancelled) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer != null) window.clearTimeout(reconnectTimer);
      if (source) source.close();
    };
  }, [enabled]);
}
