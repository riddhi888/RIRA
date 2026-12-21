import React, { useRef, useState } from 'react';
import { Camera, MessageSquareHeart, Trash2, Upload, X } from 'lucide-react';
import {
  FIELD_LIMITS,
  LANGUAGE_OPTIONS,
  ROMANCE_INTENSITY_OPTIONS,
  type CharacterId,
  type CharacterProfile,
  type PreferredLanguage,
  type RomanceIntensity,
  type WhatsAppStyleProfile,
} from '../types';
import { compressUploadedPhoto } from '../storage';
import { CharacterAvatar } from './CharacterAvatar';

interface ProfileSettingsModalProps {
  character: CharacterProfile;
  styleProfile?: WhatsAppStyleProfile | null;
  onOpenWhatsAppImport?: () => void;
  onClose: () => void;
  onSave: (updated: CharacterProfile) => Promise<void> | void;
  onClearChat: (characterId: CharacterId) => Promise<void> | void;
  onClearMemories: (characterId: CharacterId) => Promise<void> | void;
  onNotify: (msg: string) => void;
}

export const ProfileSettingsModal: React.FC<ProfileSettingsModalProps> = ({
  character,
  styleProfile,
  onOpenWhatsAppImport,
  onClose,
  onSave,
  onClearChat,
  onClearMemories,
  onNotify,
}) => {
  const [name, setName] = useState(character.name);
  const [statusText, setStatusText] = useState(character.statusText);
  const [personality, setPersonality] = useState(character.personality);
  const [tone, setTone] = useState(character.tone);
  const [bio, setBio] = useState(character.bio);
  const [preferredLanguage, setPreferredLanguage] = useState<PreferredLanguage>(
    character.preferredLanguage
  );
  const [romanceIntensity, setRomanceIntensity] = useState<RomanceIntensity>(
    character.romanceIntensity ?? 'playful'
  );
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(character.photoDataUrl);
  const [saving, setSaving] = useState(false);
  const [confirmClearChat, setConfirmClearChat] = useState(false);
  const [confirmClearMem, setConfirmClearMem] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleFileChange = async (file?: File) => {
    if (!file) return;
    try {
      const compressed = await compressUploadedPhoto(file);
      setPhotoDataUrl(compressed);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to process image.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim().slice(0, FIELD_LIMITS.CHARACTER_NAME_MAX);
    if (!cleanName) {
      onNotify('Character name cannot be empty.');
      return;
    }
    setSaving(true);
    try {
      await onSave({
        ...character,
        name: cleanName,
        statusText: statusText.trim().slice(0, FIELD_LIMITS.STATUS_TEXT_MAX) || 'Online',
        personality:
          personality.trim().slice(0, FIELD_LIMITS.PERSONALITY_MAX) || character.personality,
        tone: tone.trim().slice(0, FIELD_LIMITS.TONE_MAX) || character.tone,
        bio: bio.trim().slice(0, FIELD_LIMITS.BIO_MAX),
        preferredLanguage,
        romanceIntensity,
        photoDataUrl,
        updatedAt: Date.now(),
      });
      onNotify(`Saved ${cleanName}'s profile`);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const previewChar: CharacterProfile = {
    ...character,
    name: name || character.name,
    photoDataUrl,
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#040310]/80 backdrop-blur-md p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`${character.name} profile settings`}
    >
      <div className="w-full sm:max-w-lg max-h-[92dvh] flex flex-col rounded-t-3xl sm:rounded-3xl border border-[#F472B6]/30 bg-gradient-to-b from-[#120F33] via-[#12082A] to-[#080518] shadow-[0_24px_80px_-14px_rgba(236,72,153,0.42),0_0_40px_-12px_rgba(99,102,241,0.35)] overflow-hidden animate-sheet-in">
        <div className="sm:hidden w-10 h-1.5 bg-[#F472B6]/45 rounded-full mx-auto mt-3 shrink-0" />

        <div className="flex items-center justify-between px-5 py-4 border-b border-[#818CF8]/20 bg-[#0D0A28]/70 shrink-0">
          <div>
            <h3 className="font-display text-lg font-bold rira-gradient-text">
              {character.id === 'male' ? 'Male Chat' : 'Female Chat'} Profile
            </h3>
            <p className="text-xs text-[#C4B5FD]">
              Customize avatar, name, personality, romance vibe, and language
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#D4C6FC] hover:bg-[#1E1448] hover:text-white transition-colors"
            aria-label="Close profile settings"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
          <div className="flex items-center gap-4 rounded-2xl border border-[#818CF8]/20 bg-gradient-to-r from-[#1A1344]/60 via-[#250F45]/50 to-[#3B0D44]/35 p-4">
            <CharacterAvatar
              character={previewChar}
              size="lg"
              onUploadClick={() => fileInputRef.current?.click()}
            />
            <div className="flex flex-col gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  void handleFileChange(f);
                }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[44px] px-4 rounded-xl border border-[#A855F7]/45 bg-[#18052B] hover:bg-[#240840] text-xs font-medium text-white inline-flex items-center gap-2 transition-colors"
              >
                {photoDataUrl ? <Camera className="w-4 h-4 text-[#C084FC]" /> : <Upload className="w-4 h-4 text-[#C084FC]" />}
                <span>{photoDataUrl ? 'Change Uploaded Photo' : 'Upload Photo'}</span>
              </button>

              {photoDataUrl && (
                <button
                  type="button"
                  onClick={() => setPhotoDataUrl(null)}
                  className="min-h-[40px] px-3 rounded-xl border border-[#A855F7]/20 bg-[#050505] text-xs text-[#C4B5FD] hover:text-rose-300 hover:border-rose-500/40 inline-flex items-center gap-1.5 transition-colors self-start"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Remove Photo</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block">
              <span className="block text-xs font-medium text-[#C4B5FD] mb-1.5">Name</span>
              <input
                type="text"
                required
                maxLength={FIELD_LIMITS.CHARACTER_NAME_MAX}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-[#818CF8]/30 bg-[#070618]/90 px-3.5 text-sm text-white focus:outline-none focus:border-[#F472B6] focus:ring-2 focus:ring-[#EC4899]/25 transition-all"
              />
            </label>

            <label className="block">
              <span className="block text-xs font-medium text-[#D4C6FC] mb-1.5">Online Status</span>
              <input
                type="text"
                maxLength={FIELD_LIMITS.STATUS_TEXT_MAX}
                value={statusText}
                onChange={(e) => setStatusText(e.target.value)}
                placeholder="Online"
                className="w-full min-h-[44px] rounded-xl border border-[#818CF8]/30 bg-[#070618]/90 px-3.5 text-sm text-white focus:outline-none focus:border-[#F472B6] focus:ring-2 focus:ring-[#EC4899]/25 transition-all"
              />
            </label>
          </div>

          <label className="block">
            <span className="block text-xs font-medium text-[#D4C6FC] mb-1.5">
              Reply Language Preference
            </span>
            <select
              value={preferredLanguage}
              onChange={(e) => setPreferredLanguage(e.target.value as PreferredLanguage)}
              className="w-full min-h-[44px] rounded-xl border border-[#818CF8]/30 bg-[#070618]/90 px-3.5 text-sm text-white focus:outline-none focus:border-[#F472B6] focus:ring-2 focus:ring-[#EC4899]/25 transition-all"
            >
              {LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value} className="bg-[#0D0A28] text-white">
                  {opt.label} — {opt.hint}
                </option>
              ))}
            </select>
          </label>

          <div className="space-y-2">
            <span className="block text-xs font-medium text-[#C4B5FD]">
              Quick Personality Presets ({character.id === 'male' ? 'Male Chat' : 'Female Chat'})
            </span>
            <div className="flex flex-wrap gap-2">
              {(character.id === 'male'
                ? [
                    {
                      label: 'Calm & Playful',
                      tone: 'Grounded, witty, caring, playful, and supportive',
                      personality:
                        'Grounded, witty, caring, and effortlessly playful. Speaks like a close male best friend with dry humor, fun banter, genuine curiosity, and steady mature support when life gets tough.',
                    },
                    {
                      label: 'Chill & Funny',
                      tone: 'Relaxed, witty, friendly, and uplifting',
                      personality:
                        'Easygoing, calm, and always down to share a joke, playful teasing, weird fun facts, or debate music and movies while staying caring and loyal.',
                    },
                    {
                      label: 'Witty & Curious',
                      tone: 'Playful, curious, charming, and spontaneous',
                      personality:
                        'Spontaneous, curious, and fun—loves starting unexpected topics, asking about your dreams and hobbies, dropping lighthearted compliments, and keeping the vibe alive.',
                    },
                    {
                      label: 'Deep Support',
                      tone: 'Grounded, calm, mature, and deeply attentive',
                      personality:
                        'Steady, emotionally supportive, calm, and caring. Listens patiently when life feels heavy, offers mature perspective, and comforts you without judgment.',
                    },
                  ]
                : [
                    {
                      label: 'Calm & Sweet',
                      tone: 'Warm, expressive, sweet, playful, and empathetic',
                      personality:
                        'Warm, expressive, witty, and emotionally intuitive. Speaks like a close female best friend with sweet teasing, cozy stories, thoughtful curiosity, and gentle comfort without judgment.',
                    },
                    {
                      label: 'Warm & Funny',
                      tone: 'Sweet, expressive, caring, and playfully funny',
                      personality:
                        'Caring, sweet, and fun to talk to—loves chatting about music, movies, daily moments, funny stories, and sharing warm laughs while cheering you on.',
                    },
                    {
                      label: 'Playful & Expressive',
                      tone: 'Lively, affectionate, witty, and playfully charming',
                      personality:
                        'Expressive, curious, and full of spark—loves cute teasing, lighthearted compliments, spontaneous games, and random intriguing topics that brighten your mood.',
                    },
                    {
                      label: 'Gentle Comfort',
                      tone: 'Soft, calm, deeply caring, and reassuring',
                      personality:
                        'Gentle, calm, sweet, and emotionally tuned-in. Notices when your mood dips, offers warm comfort when you feel sad or lonely, and listens with patience.',
                    },
                  ]
              ).map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setTone(preset.tone);
                    setPersonality(preset.personality);
                  }}
                  className="min-h-[38px] px-3 rounded-xl border border-[#A855F7]/35 bg-[#160528] hover:border-[#A855F7] hover:bg-[#1F0838] text-xs font-medium text-[#E9D5FF] transition-colors whitespace-nowrap"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#C4B5FD]">
                Romantic &amp; Flirting Intensity
              </span>
              <span className="text-[11px] font-medium text-[#E879F9] capitalize">
                {romanceIntensity}
              </span>
            </div>
            <div className="grid grid-cols-4 gap-2">
              {ROMANCE_INTENSITY_OPTIONS.map((opt) => {
                const selected = romanceIntensity === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setRomanceIntensity(opt.value)}
                    className={`min-h-[42px] px-2 rounded-xl border text-xs font-semibold transition-all active:scale-[0.97] ${
                      selected
                        ? 'border-[#F472B6]/75 bg-gradient-to-br from-[#312E81]/90 via-[#581C87]/90 to-[#831843]/90 text-white shadow-[0_0_16px_-3px_rgba(236,72,153,0.45)]'
                        : 'border-[#818CF8]/25 bg-[#070618]/80 text-[#B4A7DB] hover:border-[#C084FC]/60 hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-[#A99ED4]">
              {ROMANCE_INTENSITY_OPTIONS.find((o) => o.value === romanceIntensity)?.description}
            </p>
          </div>

          <label className="block">
            <span className="block text-xs font-medium text-[#C4B5FD] mb-1.5">Tone</span>
            <input
              type="text"
              maxLength={FIELD_LIMITS.TONE_MAX}
              value={tone}
              onChange={(e) => setTone(e.target.value)}
              className="w-full min-h-[44px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3.5 text-sm text-white focus:outline-none focus:border-[#A855F7]"
            />
          </label>

          <label className="block">
            <span className="block text-xs font-medium text-[#C4B5FD] mb-1.5">Personality</span>
            <textarea
              rows={3}
              maxLength={FIELD_LIMITS.PERSONALITY_MAX}
              value={personality}
              onChange={(e) => setPersonality(e.target.value)}
              className="w-full rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-[#A855F7]"
            />
          </label>

          <label className="block">
            <span className="block text-xs font-medium text-[#C4B5FD] mb-1.5">
              Shared Vibe / Backstory
            </span>
            <textarea
              rows={2}
              maxLength={FIELD_LIMITS.BIO_MAX}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              className="w-full rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-[#A855F7]"
            />
          </label>

          {onOpenWhatsAppImport && (
            <div className="pt-3 border-t border-[#A855F7]/15">
              <button
                type="button"
                onClick={onOpenWhatsAppImport}
                className="w-full min-h-[46px] px-4 rounded-xl border border-[#A855F7]/35 bg-[#160528] hover:border-[#A855F7] hover:bg-[#1F0838] text-xs font-medium text-[#E9D5FF] flex items-center justify-between gap-3 transition-colors"
              >
                <span className="inline-flex items-center gap-2">
                  <MessageSquareHeart className="w-4 h-4 text-[#C084FC]" />
                  <span>WhatsApp Chat Style Import</span>
                </span>
                <span className="text-[11px] text-[#A998C9]">
                  {styleProfile
                    ? styleProfile.enabled
                      ? 'Active'
                      : 'Paused'
                    : 'Not imported'}
                </span>
              </button>
            </div>
          )}

          <div className="pt-3 border-t border-[#A855F7]/15 space-y-2.5">
            <div className="text-xs font-medium text-[#C4B5FD]">
              Reset {character.name}’s Private Data
            </div>
            <div className="flex flex-wrap gap-2.5">
              {!confirmClearChat ? (
                <button
                  type="button"
                  onClick={() => setConfirmClearChat(true)}
                  className="min-h-[42px] px-3.5 rounded-xl border border-rose-500/35 bg-[#160516] text-xs font-medium text-rose-200 hover:border-rose-400 transition-colors"
                >
                  Clear Chat History
                </button>
              ) : (
                <button
                  type="button"
                  onClick={async () => {
                    await onClearChat(character.id);
                    setConfirmClearChat(false);
                    onNotify(`Cleared ${character.name}'s chat history`);
                  }}
                  className="min-h-[42px] px-3.5 rounded-xl bg-rose-600 text-xs font-semibold text-white"
                >
                  Confirm Clear Chat
                </button>
              )}

              {!confirmClearMem ? (
                <button
                  type="button"
                  onClick={() => setConfirmClearMem(true)}
                  className="min-h-[42px] px-3.5 rounded-xl border border-rose-500/35 bg-[#160516] text-xs font-medium text-rose-200 hover:border-rose-400 transition-colors"
                >
                  Clear Memories
                </button>
              ) : (
                <button
                  type="button"
                  onClick={async () => {
                    await onClearMemories(character.id);
                    setConfirmClearMem(false);
                    onNotify(`Cleared ${character.name}'s memories`);
                  }}
                  className="min-h-[42px] px-3.5 rounded-xl bg-rose-600 text-xs font-semibold text-white"
                >
                  Confirm Clear Memories
                </button>
              )}
            </div>
          </div>

          <div className="sticky bottom-0 pt-3 pb-1 bg-gradient-to-t from-[#080518] via-[#080518] to-transparent flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 min-h-[48px] rounded-2xl border border-[#818CF8]/30 bg-[#120E30] text-sm font-medium text-[#E9D5FF] hover:bg-[#1C1546] transition-all active:scale-[0.98]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex-1 min-h-[48px] rounded-2xl neon-button text-sm font-semibold text-white disabled:opacity-60"
            >
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
