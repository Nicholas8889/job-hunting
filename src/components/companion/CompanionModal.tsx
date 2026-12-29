import { X } from 'lucide-react';
import type { AgentDevicePublic } from '@shared/types';
import { CompanionPanel } from './CompanionPanel';

interface CompanionModalProps {
  devices: AgentDevicePublic[];
  loading: boolean;
  onRefresh: () => Promise<void>;
  onRevoke: (deviceId: string) => Promise<void>;
  onOpenManualCode: (code: string) => void;
  onClose: () => void;
  onNotify?: (message: string, kind?: 'info' | 'success' | 'error') => void;
}

export function CompanionModal({
  devices,
  loading,
  onRefresh,
  onRevoke,
  onOpenManualCode,
  onClose,
  onNotify,
}: CompanionModalProps) {
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Laptop Companion">
      <div className="modal-panel" style={{ maxWidth: 640 }}>
        <div className="modal-header">
          <h2 className="font-display" style={{ fontSize: 19, margin: 0 }}>
            Laptop Companion (Go Bridge)
          </h2>
          <button type="button" className="btn-secondary btn-sm" onClick={onClose} aria-label="Tutup">
            <X size={15} />
          </button>
        </div>
        <div className="modal-body" style={{ padding: 18 }}>
          <CompanionPanel
            devices={devices}
            loading={loading}
            onRefresh={onRefresh}
            onRevoke={onRevoke}
            onOpenManualCode={(code) => {
              onClose();
              onOpenManualCode(code);
            }}
            onNotify={onNotify}
          />
        </div>
      </div>
    </div>
  );
}
