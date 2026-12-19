import React, { useRef, useState } from 'react';
import {
  AudioLines,
  Camera,
  Check,
  MessageCircle,
  Pencil,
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
    <div className="mx-auto w-full max-w-5xl px-4 pt-6 pb-8 sm:px-6 sm:pt-10">
      <div className="mb-8 flex items-center gap-4 sm:gap-5">
        <img
          src="/src/assets/images/rira_app_logo_1797698893753.jpg"
          alt="RIRA app icon"
          referrerPolicy="no-referrer"
          className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl object-cover border border-[#A855F7]/45 shadow-[0_0_28px_rgba(168,85,247,0.4)] shrink-0"
        />
        <div className="flex flex-col gap-1.5 min-w-0">
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white [text-wrap:balance] drop-shadow-[0_0_24px_rgba(168,85,247,0.35)]">
            MY BEST FRIEND
          </h1>
          <p className="text-sm sm:text-base text-[#C4B5FD] max-w-xl leading-relaxed">
            Two distinct companions with separate conversations, private memories, and natural fluency in Bengali, Banglish, Hindi, and English.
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

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5 sm:gap-6">
        {orderedIds.map((charId) => {
          const char = characters[charId];
          const messages = messagesByChar[charId] || [];
          const memories = memoriesByChar[charId] || [];
          const unreadCount = unreadByChar[charId] || 0;
          const autoOn = schedule.autoMessagesEnabled && schedule.characters[charId]?.enabled;
          const lastMessage = messages[messages.length - 1];
          const isEditing = editingNameFor === charId;
          const fileInputRef = charId === 'male' ? maleFileRef : femaleFileRef;
          const roleLabel = charId === 'male' ? 'Male Best Friend' : 'Female Best Friend';

          return (
            <section
              key={charId}
              className="neon-card rounded-3xl p-5 sm:p-6 flex flex-col justify-between transition-all duration-200"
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
                      <div className="absolute inset-0 rounded-3xl bg-black/75 flex items-center justify-center text-xs font-medium text-[#C084FC]">
                        Saving...
                      </div>
                    )}
                  </div>

                  <div className="min-w-0 flex-1 pt-1">
                    <div className="text-xs font-medium text-[#C084FC] tracking-wide">
                      {roleLabel}
                    </div>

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
                          className="w-full min-w-0 rounded-xl border border-[#A855F7]/60 bg-[#050505] px-3 py-2 text-base font-semibold text-white focus:outline-none focus:ring-2 focus:ring-[#A855F7]"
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
                          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border border-[#A855F7]/30 bg-[#18052B] text-[#C4B5FD] shrink-0"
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
                          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#C4B5FD] hover:text-white hover:bg-[#18052B] transition-colors shrink-0"
                          title={`Rename ${char.name}`}
                          aria-label={`Edit ${char.name} name`}
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                      </div>
                    )}

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#C4B5FD]">
                      <span className="font-medium text-[#4ADE80]">{char.statusText || 'Online'}</span>
                      <span aria-hidden="true" className="text-[#A855F7]/60">·</span>
                      <span className="font-mono-num">{messages.length} msgs</span>
                      <span aria-hidden="true" className="text-[#A855F7]/60">·</span>
                      <span className="font-mono-num">{memories.length} memories</span>
                      {autoOn && (
                        <>
                          <span aria-hidden="true" className="text-[#A855F7]/60">·</span>
                          <span className="text-[#C084FC]">Auto check-ins on</span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="mt-5 pt-4 border-t border-[#A855F7]/15">
                  {lastMessage ? (
                    <p className="text-sm text-[#D8CCF5] line-clamp-2 leading-relaxed">
                      <span className="text-[#C084FC] font-medium">
                        {lastMessage.role === 'user' ? 'You: ' : `${char.name}: `}
                      </span>
                      {lastMessage.content}
                    </p>
                  ) : (
                    <p className="text-sm text-[#A998C9] line-clamp-2 leading-relaxed">
                      {char.bio}
                    </p>
                  )}
                </div>
              </div>

              <div className="mt-5 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                <button
                  type="button"
                  onClick={() => onOpenChat(charId)}
                  className="flex-1 min-h-[48px] px-5 rounded-2xl neon-button text-sm font-semibold text-white inline-flex items-center justify-center gap-2 transition-transform active:scale-[0.98] whitespace-nowrap"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>Chat with {char.name}</span>
                  {unreadCount > 0 && (
                    <span className="ml-1 min-w-[20px] h-5 px-1.5 rounded-full bg-[#050505]/70 border border-[#C084FC]/60 text-[11px] font-bold text-[#E9D5FF] font-mono-num inline-flex items-center justify-center">
                      {unreadCount} new
                    </span>
                  )}
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenVoiceMode(charId)}
                    className="flex-1 sm:flex-none min-h-[48px] px-4 rounded-2xl border border-[#A855F7]/30 bg-[#120420] hover:bg-[#18052B] hover:border-[#A855F7]/60 text-xs font-medium text-[#E9D5FF] inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
                    title={`Voice conversation with ${char.name}`}
                  >
                    <AudioLines className="w-4 h-4 text-[#A855F7]" />
                    <span>Voice</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="flex-1 sm:flex-none min-h-[48px] px-4 rounded-2xl border border-[#A855F7]/30 bg-[#120420] hover:bg-[#18052B] hover:border-[#A855F7]/60 text-xs font-medium text-[#E9D5FF] inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
                    title="Upload character photo"
                  >
                    <Camera className="w-4 h-4 text-[#A855F7]" />
                    <span>{char.photoDataUrl ? 'Photo' : 'Upload Photo'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenProfileSettings(charId)}
                    className="min-h-[48px] min-w-[48px] px-3 rounded-2xl border border-[#A855F7]/30 bg-[#120420] hover:bg-[#18052B] hover:border-[#A855F7]/60 text-xs font-medium text-[#E9D5FF] inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                    title="Profile Settings"
                    aria-label={`${char.name} profile settings`}
                  >
                    <SlidersHorizontal className="w-4 h-4 text-[#A855F7]" />
                    <span className="hidden xl:inline">Settings</span>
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
