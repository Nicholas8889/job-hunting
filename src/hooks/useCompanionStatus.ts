import { useCallback, useEffect, useState } from 'react';
import type { AgentDevicePublic } from '@shared/types';
import { api } from '../lib/api';

export function useCompanionStatus(enabled: boolean) {
  const [devices, setDevices] = useState<AgentDevicePublic[]>([]);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    try {
      const list = await api.listAgentDevices();
      setDevices(list);
    } catch {
      // Ignore transient polling failures
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    void refresh();

    let timer: number | null = null;
    const schedule = () => {
      if (timer != null) window.clearTimeout(timer);
      if (document.visibilityState === 'hidden') return;
      timer = window.setTimeout(async () => {
        await refresh();
        schedule();
      }, 45_000);
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refresh();
        schedule();
      } else if (timer != null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const onFocus = () => {
      if (document.visibilityState === 'visible') void refresh();
    };

    schedule();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    return () => {
      if (timer != null) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
    };
  }, [enabled, refresh]);

  const activeDevices = devices.filter((d) => d.status === 'active');
  const onlineDevices = activeDevices.filter((d) => d.online);
  const primaryDevice = onlineDevices[0] ?? activeDevices[0] ?? null;

  const revokeDevice = useCallback(
    async (deviceId: string) => {
      await api.revokeAgentDevice(deviceId);
      await refresh();
    },
    [refresh]
  );

  return {
    devices,
    activeDevices,
    onlineDevices,
    primaryDevice,
    loading,
    refresh,
    revokeDevice,
  };
}
