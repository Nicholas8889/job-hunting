import type { SseEventMessage, SseEventType } from '../shared/types.js';

type Listener = (event: SseEventMessage) => void;

class SseHub {
  private listeners = new Set<Listener>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit<T = unknown>(type: SseEventType, payload: T, applicationId?: string): void {
    const event: SseEventMessage<T> = {
      type,
      applicationId,
      payload,
      timestamp: new Date().toISOString(),
    };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Ignore broken client listeners; stream cleanup unsubscribes them
      }
    }
  }

  get clientCount(): number {
    return this.listeners.size;
  }
}

export const sseHub = new SseHub();
