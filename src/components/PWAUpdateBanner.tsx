import React from 'react';
import { RefreshCw, X } from 'lucide-react';

interface PWAUpdateBannerProps {
  visible: boolean;
  isUpdating: boolean;
  onUpdate: () => void;
  onDismiss: () => void;
}

export const PWAUpdateBanner: React.FC<PWAUpdateBannerProps> = ({
  visible,
  isUpdating,
  onUpdate,
  onDismiss,
}) => {
  if (!visible) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 w-[min(92vw,380px)] rounded-2xl neon-toast px-3.5 py-2.5 flex items-center gap-2.5 animate-message-in"
    >
      <div className="shrink-0 w-8 h-8 rounded-xl bg-gradient-to-br from-[#312E81]/85 via-[#581C87]/85 to-[#831843]/85 border border-[#F472B6]/45 flex items-center justify-center">
        <RefreshCw className={`w-4 h-4 text-[#F9A8D4] ${isUpdating ? 'animate-spin' : ''}`} />
      </div>
      <span className="flex-1 min-w-0 text-xs sm:text-sm font-medium text-[#F7F4FF] truncate">
        New update available
      </span>
      <button
        type="button"
        disabled={isUpdating}
        onClick={onUpdate}
        className="shrink-0 min-h-[34px] px-3 rounded-xl neon-button text-xs font-semibold text-white whitespace-nowrap disabled:opacity-70"
      >
        {isUpdating ? 'Updating…' : 'Update Now'}
      </button>
      <button
        type="button"
        onClick={onDismiss}
        disabled={isUpdating}
        aria-label="Dismiss update notification"
        className="shrink-0 min-h-[32px] min-w-[32px] rounded-lg flex items-center justify-center text-[#C4B5FD] hover:text-white hover:bg-white/10 transition-colors disabled:opacity-50"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
