import React from 'react';
import { Camera, User } from 'lucide-react';
import type { CharacterProfile } from '../types';

interface CharacterAvatarProps {
  character: CharacterProfile;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  showOnlineIndicator?: boolean;
  onUploadClick?: () => void;
}

export const CharacterAvatar: React.FC<CharacterAvatarProps> = ({
  character,
  size = 'lg',
  showOnlineIndicator = false,
  onUploadClick,
}) => {
  const sizeClasses = {
    sm: 'w-10 h-10 rounded-xl',
    md: 'w-12 h-12 rounded-2xl',
    lg: 'w-24 h-24 sm:w-28 sm:h-28 rounded-3xl',
    xl: 'w-28 h-28 sm:w-32 sm:h-32 rounded-3xl',
  }[size];

  const iconSizes = {
    sm: 'w-5 h-5',
    md: 'w-6 h-6',
    lg: 'w-10 h-10',
    xl: 'w-12 h-12',
  }[size];

  const initials = character.name
    .trim()
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="relative inline-flex shrink-0">
      <div
        className={`${sizeClasses} relative overflow-hidden bg-[#110D2E] border border-[#F472B6]/35 neon-avatar-ring flex items-center justify-center transition-transform duration-200`}
      >
        {character.photoDataUrl ? (
          <img
            src={character.photoDataUrl}
            alt={`${character.name} avatar`}
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="flex flex-col items-center justify-center w-full h-full bg-gradient-to-br from-[#1E1B4B] via-[#2E1065] to-[#4A044E] text-[#F5D0FE] select-none">
            {size === 'sm' || size === 'md' ? (
              <span className="font-display font-semibold text-sm tracking-wide">
                {initials || <User className={iconSizes} />}
              </span>
            ) : (
              <>
                <User className={`${iconSizes} opacity-85 text-[#F472B6]`} />
                <span className="mt-1 text-[11px] font-medium text-[#E9D5FF]/90">
                  Upload Photo
                </span>
              </>
            )}
          </div>
        )}

        {onUploadClick && (
          <button
            type="button"
            onClick={onUploadClick}
            title={`Upload photo for ${character.name}`}
            aria-label={`Upload photo for ${character.name}`}
            className="absolute inset-0 flex items-end justify-end p-2 bg-gradient-to-t from-[#060516]/80 via-transparent to-transparent opacity-90 hover:opacity-100 transition-opacity cursor-pointer"
          >
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[#120D2D]/90 border border-[#F472B6]/55 text-[#F5F3FF] shadow-[0_4px_14px_rgba(236,72,153,0.35)]">
              <Camera className="w-4 h-4 text-[#F472B6]" />
            </span>
          </button>
        )}
      </div>

      {showOnlineIndicator && (
        <span
          aria-hidden="true"
          className="absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full bg-[#22C55E] ring-2 ring-[#070616] shadow-[0_0_10px_rgba(34,197,94,0.85)]"
        />
      )}
    </div>
  );
};
