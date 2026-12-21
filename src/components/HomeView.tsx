import React, { useRef, useState } from 'react';
import {
  Camera,
  Check,
  MessageCircle,
  Pencil,
  PhoneCall,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type {
  CharacterId,
  CharacterProfile,
  ChatMessage,
  MemoryItem,
  ScheduleSettings,
} from '../types';
import { FIELD_LIMITS } from '../types';
import { compressUploadedPhoto } from '../storage';
import { CharacterAvatar } from './CharacterAvatar';

interface HomeViewProps {
  characters: Record<CharacterId, CharacterProfile>;
  messagesByChar: Record<CharacterId, ChatMessage[]>;
  memoriesByChar: Record<CharacterId, MemoryItem[]>;
  unreadByChar: Record<CharacterId, number>;
  schedule: ScheduleSettings;
  onOpenChat: (characterId: CharacterId) => void;
  onOpenVoiceMode: (characterId: CharacterId) => void;
  onOpenProfileSettings: (characterId: CharacterId) => void;
  onUpdateCharacter: (updated: CharacterProfile) => Promise<void> | void;
  onNotify: (msg: string) => void;
}

export const HomeView: React.FC<HomeViewProps> = ({
  characters,
  messagesByChar,
  memoriesByChar,
  unreadByChar,
  schedule,
  onOpenChat,
  onOpenVoiceMode,
  onOpenProfileSettings,
  onUpdateCharacter,
  onNotify,
}) => {
  const [editingNameFor, setEditingNameFor] = useState<CharacterId | null>(null);
  const [draftName, setDraftName] = useState('');
  const [uploadingFor, setUploadingFor] = useState<CharacterId | null>(null);
  const maleFileRef = useRef<HTMLInputElement | null>(null);
  const femaleFileRef = useRef<HTMLInputElement | null>(null);

  const startInlineEdit = (char: CharacterProfile) => {
    setEditingNameFor(char.id);
    setDraftName(char.name);
  };

  const commitInlineEdit = async (char: CharacterProfile) => {
    const trimmed = draftName.trim().slice(0, FIELD_LIMITS.CHARACTER_NAME_MAX);
    setEditingNameFor(null);
    if (!trimmed || trimmed === char.name) return;
    await onUpdateCharacter({
      ...char,
      name: trimmed,
      updatedAt: Date.now(),
    });
    onNotify(`Renamed to ${trimmed}`);
  };

  const handlePhotoUpload = async (characterId: CharacterId, file?: File) => {
    if (!file) return;
    setUploadingFor(characterId);
    try {
      const dataUrl = await compressUploadedPhoto(file);
      const current = characters[characterId];
      await onUpdateCharacter({
        ...current,
        photoDataUrl: dataUrl,
        updatedAt: Date.now(),
      });
      onNotify(`Updated ${current.name}'s photo`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to upload photo.');
    } finally {
      setUploadingFor(null);
    }
  };

  const orderedIds: CharacterId[] = ['male', 'female'];

  return (
    <div className="mx-auto w-full max-w-5xl px-4 pt-6 pb-8 sm:px-6 sm:pt-10 animate-view-in">
      <div className="mb-8 flex items-center gap-4 sm:gap-5">
        <div className="relative shrink-0">
          <img
            src="/src/assets/images/rira_app_logo_1797698893753.jpg"
            alt="RIRA app icon"
            referrerPolicy="no-referrer"
            className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl object-cover border border-[#F472B6]/45 shadow-[0_0_30px_-6px_rgba(236,72,153,0.5),0_0_24px_-8px_rgba(99,102,241,0.45)]"
          />
        </div>
        <div className="flex flex-col gap-1.5 min-w-0">
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight rira-gradient-text [text-wrap:balance]">
            RIRA
          </h1>
          <p className="text-sm sm:text-base text-[#D4C6FC] max-w-xl leading-relaxed">
            Two separate chats — Male Chat and Female Chat — each with its own personality, independent history, private memory, and live voice calling.
          </p>
        </div>
      </div>

      <input
        ref={maleFileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          void handlePhotoUpload('male', f);
        }}
      />
      <input
        ref={femaleFileRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          void handlePhotoUpload('female', f);
        }}
      />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5 sm:gap-6 items-stretch">
        {orderedIds.map((charId) => {
          const char = characters[charId];
          const messages = messagesByChar[charId] || [];
          const memories = memoriesByChar[charId] || [];
          const unreadCount = unreadByChar[charId] || 0;
          const autoOn = schedule.autoMessagesEnabled && schedule.characters[charId]?.enabled;
          const lastMessage = messages[messages.length - 1];
          const isEditing = editingNameFor === charId;
          const fileInputRef = charId === 'male' ? maleFileRef : femaleFileRef;
          const roleLabel = charId === 'male' ? 'Male Chat' : 'Female Chat';

          return (
            <section
              key={charId}
              className="neon-card rounded-3xl p-5 sm:p-6 flex flex-col justify-between"
            >
              <div>
                <div className="flex items-start gap-4 sm:gap-5">
                  <div className="relative shrink-0">
                    <CharacterAvatar
                      character={char}
                      size="lg"
                      showOnlineIndicator
                      onUploadClick={() => fileInputRef.current?.click()}
                    />
                    {uploadingFor === charId && (
                      <div className="absolute inset-0 rounded-3xl bg-[#070616]/80 backdrop-blur-sm flex items-center justify-center text-xs font-medium text-[#F472B6]">
                        Saving...
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 flex-1 pt-1">
                    {char.name.toLowerCase() !== roleLabel.toLowerCase() && (
                      <div className={`text-xs font-medium tracking-wide ${charId === 'female' ? 'text-[#F472B6]' : 'text-[#A5B4FC]'}`}>
                        {roleLabel}
                      </div>
                    )}

                    {isEditing ? (
                      <div className="mt-1.5 flex items-center gap-1.5">
                        <input
                          type="text"
                          value={draftName}
                          maxLength={FIELD_LIMITS.CHARACTER_NAME_MAX}
                          autoFocus
                          onChange={(e) => setDraftName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void commitInlineEdit(char);
                            if (e.key === 'Escape') setEditingNameFor(null);
                          }}
                          className="w-full min-w-0 rounded-xl border border-[#F472B6]/60 bg-[#070616]/90 px-3 py-2 text-base font-semibold text-white focus:outline-none focus:ring-2 focus:ring-[#EC4899]/50"
                          aria-label={`Edit ${roleLabel} name`}
                        />
                        <button
                          type="button"
                          onClick={() => void commitInlineEdit(char)}
                          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl neon-button text-white shrink-0"
                          aria-label="Save name"
                        >
                          <Check className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingNameFor(null)}
                          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-[#A855F7]/30 bg-[#140F34] text-[#D4C6FC] shrink-0"
                          aria-label="Cancel name edit"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    ) : (
                      <div className="mt-1 flex items-center gap-2">
                        <h2 className="font-display text-2xl font-bold text-white truncate">
                          {char.name}
                        </h2>
                        <button
                          type="button"
                          onClick={() => startInlineEdit(char)}
                          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#D4C6FC] hover:text-white hover:bg-[#1E1448] transition-colors shrink-0"
                          title={`Rename ${char.name}`}
                          aria-label={`Edit ${char.name} name`}
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                      </div>
                    )}

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#C4B5FD]">
                      <span className="font-medium text-[#4ADE80]">{char.statusText || 'Online'}</span>
                      <span aria-hidden="true" className="text-[#A855F7]/50">·</span>
                      <span className="font-mono-num">{messages.length} msgs</span>
                      <span aria-hidden="true" className="text-[#A855F7]/50">·</span>
                      <span className="font-mono-num">{memories.length} memories</span>
                      {autoOn && (
                        <>
                          <span aria-hidden="true" className="text-[#A855F7]/50">·</span>
                          <span className="text-[#F472B6]">Auto check-ins on</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="mt-5 pt-4 border-t border-[#818CF8]/18">
                  {lastMessage ? (
                    <p className="text-sm text-[#E4DCFC] line-clamp-2 leading-relaxed">
                      <span className={lastMessage.role === 'user' ? 'text-[#F472B6] font-medium' : 'text-[#C084FC] font-medium'}>
                        {lastMessage.role === 'user' ? 'You: ' : `${char.name}: `}
                      </span>
                      {lastMessage.content}
                    </p>
                  ) : (
                    <p className="text-sm text-[#A99ED4] line-clamp-2 leading-relaxed">
                      {char.bio}
                    </p>
                  )}
                </div>
              </div>

              <div className="mt-5 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => onOpenChat(charId)}
                  className="flex-1 min-h-[48px] px-5 rounded-2xl neon-button text-sm font-semibold text-white inline-flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <MessageCircle className="w-4 h-4 shrink-0" />
                  <span>{/chat$/i.test(char.name.trim()) ? `Open ${char.name}` : `Chat with ${char.name}`}</span>
                  {unreadCount > 0 && (
                    <span className="ml-1 min-w-[20px] h-5 px-1.5 rounded-full bg-[#070616]/80 border border-[#F472B6]/65 text-[11px] font-bold text-[#FCE7F3] font-mono-num inline-flex items-center justify-center">
                      {unreadCount} new
                    </span>
                  )}
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenVoiceMode(charId)}
                    className="flex-1 sm:flex-none min-h-[48px] px-4 rounded-2xl border border-[#818CF8]/35 bg-[#120F33]/90 hover:bg-[#1D154B] hover:border-[#F472B6]/60 text-xs font-semibold text-[#F5F3FF] inline-flex items-center justify-center gap-2 transition-all active:scale-[0.97] whitespace-nowrap"
                    title={`Start live voice call with ${char.name}`}
                  >
                    <PhoneCall className="w-4 h-4 text-[#F472B6]" />
                    <span>Call</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex-1 sm:flex-none min-h-[48px] px-4 rounded-2xl border border-[#A855F7]/30 bg-[#120D2E]/85 hover:bg-[#1B1242] hover:border-[#A855F7]/60 text-xs font-medium text-[#E9D5FF] inline-flex items-center justify-center gap-2 transition-all active:scale-[0.97] whitespace-nowrap"
                    title="Upload character photo"
                  >
                    <Camera className="w-4 h-4 text-[#C084FC]" />
                    <span>{char.photoDataUrl ? 'Photo' : 'Upload Photo'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenProfileSettings(charId)}
                    className="min-h-[48px] min-w-[48px] px-3 rounded-2xl border border-[#A855F7]/30 bg-[#120D2E]/85 hover:bg-[#1B1242] hover:border-[#A855F7]/60 text-xs font-medium text-[#E9D5FF] inline-flex items-center justify-center gap-1.5 transition-all active:scale-[0.97] whitespace-nowrap"
                    title="Profile Settings"
                    aria-label={`${char.name} profile settings`}
                  >
                    <SlidersHorizontal className="w-4 h-4 text-[#C084FC]" />
                    <span className="hidden xl:inline">Profile</span>
                  </button>
                </div>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
};
