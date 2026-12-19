import React, { useState } from 'react';

const EMOJI_GROUPS: { label: string; emojis: string[] }[] = [
  {
    label: 'Smileys',
    emojis: ['😊', '😂', '🥹', '😍', '🥰', '😎', '🤗', '🤭', '😅', '😭', '😤', '😴', '🤯', '🫶', '✨', '🔥'],
  },
  {
    label: 'Hearts & Support',
    emojis: ['💜', '❤️', '🫂', '🤝', '🙌', '👏', '🎉', '🌟', '💫', '🌈', '🦋', '🌸', '🙏', '💯', '✌️', '🤞'],
  },
  {
    label: 'Vibes & Food',
    emojis: ['☕', '🍵', '🍕', '🍜', '🍫', '🎧', '🎵', '🎬', '📸', '🌙', '☔', '⚡', '🚀', '📚', '🎮', '🏡'],
  },
];

interface EmojiPickerPopoverProps {
  onSelect: (emoji: string) => void;
  onClose: () => void;
}

export const EmojiPickerPopover: React.FC<EmojiPickerPopoverProps> = ({
  onSelect,
  onClose,
}) => {
  const [activeGroup, setActiveGroup] = useState(0);

  return (
    <div className="absolute bottom-full left-0 mb-2 w-72 sm:w-80 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-[#A855F7]/40 bg-[#0D0318] p-3 shadow-[0_12px_40px_rgba(0,0,0,0.85)] z-30">
      <div className="flex items-center justify-between gap-1 pb-2 mb-2 border-b border-[#A855F7]/20">
        <div className="flex items-center gap-1">
          {EMOJI_GROUPS.map((group, idx) => (
            <button
              key={group.label}
              type="button"
              onClick={() => setActiveGroup(idx)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition-colors whitespace-nowrap ${
                activeGroup === idx
                  ? 'bg-[#A855F7] text-white'
                  : 'text-[#C4B5FD] hover:bg-[#18052B]'
              }`}
            >
              {group.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="px-2 py-1 rounded-lg text-xs text-[#C4B5FD] hover:bg-[#18052B]"
          aria-label="Close emoji picker"
        >
          ✕
        </button>
      </div>

      <div className="grid grid-cols-8 gap-1">
        {EMOJI_GROUPS[activeGroup].emojis.map((emoji) => (
          <button
            key={emoji}
            type="button"
            onClick={() => onSelect(emoji)}
            className="h-9 w-9 flex items-center justify-center rounded-lg text-xl hover:bg-[#18052B] active:scale-95 transition-transform"
          >
            {emoji}
          </button>
        ))}
      </div>
    </div>
  );
};
