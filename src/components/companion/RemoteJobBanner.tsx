import { Laptop, XCircle } from 'lucide-react';

interface RemoteJobBannerProps {
  deviceName?: string | null;
  activityText?: string | null;
  queuedAt?: string | null;
  onOpenCompanion: () => void;
  onCancel?: () => void;
}

export function RemoteJobBanner({
  deviceName,
  activityText,
  queuedAt,
  onOpenCompanion,
  onCancel,
}: RemoteJobBannerProps) {
  const elapsedMin = queuedAt
    ? Math.max(0, Math.floor((Date.now() - new Date(queuedAt).getTime()) / 60_000))
    : 0;

  return (
    <div
      className="banner banner-warning"
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 12,
        flexWrap: 'wrap',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
        <span className="dot-waiting" aria-hidden="true" />
        <span>
          {deviceName ? (
            <>
              Dijalankan di <strong>{deviceName}</strong>…
            </>
          ) : (
            activityText || 'Menunggu laptop companion terhubung…'
          )}
          {!deviceName && elapsedMin >= 2 ? ` (sudah ${elapsedMin} mnt)` : ''}
        </span>
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" className="btn-secondary btn-sm" onClick={onOpenCompanion}>
          <Laptop size={12} /> Cek Companion
        </button>
        {onCancel && (
          <button type="button" className="btn-danger btn-sm" onClick={onCancel}>
            <XCircle size={12} /> Batalkan
          </button>
        )}
      </div>
    </div>
  );
}
