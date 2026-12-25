import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Brain,
  Bell,
  BellOff,
  Camera,
  Check,
  Clock,
  Cloud,
  CloudOff,
  Copy,
  Download,
  HelpCircle,
  Languages,
  LogIn,
  LogOut,
  MessageSquareOff,
  Moon,
  Palette,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  UserCheck,
  Volume2,
} from 'lucide-react';
import {
  FIELD_LIMITS,
  FREQUENCY_OPTIONS,
  INTERVAL_PRESETS,
  LANGUAGE_OPTIONS,
  ROMANCE_INTENSITY_OPTIONS,
  THEME_ACCENT_OPTIONS,
  THEME_SURFACE_OPTIONS,
  VOICE_LANGUAGE_OPTIONS,
  type CharacterId,
  type CharacterProfile,
  type CharacterScheduleConfig,
  type ChatMessage,
  type DarkThemePreferences,
  type MemoryItem,
  type NotificationFrequency,
  type PreferredLanguage,
  type RomanceIntensity,
  type ScheduleSettings,
  type ThemeGlowLevel,
  type UserSettings,
  type VoiceLanguage,
  type VoicePreferences,
  type WhatsAppStyleProfile,
} from '../types';
import {
  compressUploadedPhoto,
  DEFAULT_THEME_PREFERENCES,
} from '../storage';
import {
  getPushStatus,
  subscribeToWebPush,
  unsubscribeFromWebPush,
  type PushSupportStatus,
} from '../push';
import { useBrowserVoices } from '../voice';
import { CharacterAvatar } from './CharacterAvatar';
import { PWAInstallButton } from './PWAInstallButton';
import { WhatsAppImportCard } from './WhatsAppImportCard';

interface SettingsViewProps {
  user: User | null;
  isSyncing: boolean;
  clientId: string;
  settings: UserSettings;
  voicePrefs: VoicePreferences;
  themePrefs: DarkThemePreferences;
  schedule: ScheduleSettings;
  characters: Record<CharacterId, CharacterProfile>;
  messagesByChar: Record<CharacterId, ChatMessage[]>;
  memoriesByChar: Record<CharacterId, MemoryItem[]>;
  styleProfilesByChar: Record<CharacterId, WhatsAppStyleProfile | null>;
  matureModeEnabled: boolean;
  initialSection?: SettingsSection;
  initialStyleCharId?: CharacterId;
  onUpdateSettings: (next: UserSettings) => Promise<void> | void;
  onToggleMatureMode: (enabled: boolean) => void;
  onUpdateCharacter: (updated: CharacterProfile) => Promise<void> | void;
  onUpdateVoicePrefs: (next: VoicePreferences) => void;
  onUpdateThemePrefs: (next: DarkThemePreferences) => void;
  onUpdateSchedule: (next: ScheduleSettings) => Promise<void> | void;
  onTriggerProactive: (
    characterId: CharacterId,
    ignoreQuietHours?: boolean
  ) => Promise<{ delivered?: boolean; skippedReason?: string }>;
  onOpenMemories: (id: CharacterId) => void;
  onSaveStyleProfile: (profile: WhatsAppStyleProfile) => Promise<void> | void;
  onToggleStyleProfile: (characterId: CharacterId, enabled: boolean) => Promise<void> | void;
  onDeleteStyleProfile: (characterId: CharacterId) => Promise<void> | void;
  onClearChat: (characterId: CharacterId) => Promise<void> | void;
  onClearMemories: (characterId: CharacterId) => Promise<void> | void;
  onSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onManualSync: () => Promise<void>;
  onNotify: (msg: string) => void;
}

type SettingsSection = 'all' | 'friends' | 'whatsapp' | 'schedule' | 'voice' | 'theme' | 'data';

const SECTION_TABS: Array<{ id: SettingsSection; label: string }> = [
  { id: 'all', label: 'All Settings' },
  { id: 'friends', label: 'Male & Female Chats' },
  { id: 'whatsapp', label: 'WhatsApp Style' },
  { id: 'schedule', label: 'Auto & Quiet Hours' },
  { id: 'voice', label: 'Language & Voice' },
  { id: 'theme', label: 'Dark Theme' },
  { id: 'data', label: 'Memory & Chat Data' },
];

const SLOT_LABELS: Array<{
  key: keyof Pick<
    CharacterScheduleConfig,
    | 'morningEnabled'
    | 'afternoonEnabled'
    | 'eveningEnabled'
    | 'nightEnabled'
    | 'spontaneousEnabled'
  >;
  label: string;
  hint: string;
}> = [
  { key: 'morningEnabled', label: 'Good Morning', hint: 'Once daily · 06:00–11:30' },
  { key: 'afternoonEnabled', label: 'Afternoon', hint: '12:00 – 17:00' },
  { key: 'eveningEnabled', label: 'Evening', hint: '17:00 – 21:00' },
  { key: 'nightEnabled', label: 'Good Night', hint: 'Once daily · 20:30–23:30' },
  { key: 'spontaneousEnabled', label: 'Occasional Check-ins', hint: 'Feelings & ongoing chats' },
];

const PERSONALITY_PRESETS: Record<
  CharacterId,
  Array<{ label: string; tone: string; personality: string }>
> = {
  male: [
    {
      label: 'Calm & Playful',
      tone: 'Calm, caring, playful, and genuinely supportive',
      personality:
        'Calm, caring, friendly, and emotionally supportive. Sometimes funny and a little playful, speaking naturally like a close male best friend who checks on your day, chats about movies and music, and always has your back.',
    },
    {
      label: 'Chill & Funny',
      tone: 'Relaxed, witty, friendly, and uplifting',
      personality:
        'Easygoing, calm, and always down to share a joke, debate music or movies, and bring light energy to your day while staying caring and loyal.',
    },
    {
      label: 'Deep Support',
      tone: 'Grounded, calm, warm, and deeply attentive',
      personality:
        'Steady, emotionally supportive, calm, and caring. Listens closely when life feels heavy, remembers what matters to you, and comforts you without judgment.',
    },
  ],
  female: [
    {
      label: 'Calm & Sweet',
      tone: 'Calm, sweet, warm, supportive, and lighthearted',
      personality:
        'Calm, caring, sweet, and deeply supportive. Sometimes funny in a warm, natural way, speaking like a close female best friend who remembers the little things, asks about your day, and comforts you gently.',
    },
    {
      label: 'Warm & Funny',
      tone: 'Sweet, expressive, caring, and playfully funny',
      personality:
        'Caring, sweet, and fun to talk to—loves chatting about music, movies, daily moments, and sharing warm laughs while always cheering you on.',
    },
    {
      label: 'Gentle Comfort',
      tone: 'Soft, calm, deeply caring, and reassuring',
      personality:
        'Gentle, calm, sweet, and emotionally tuned-in. Notices when your mood dips, offers warm comfort when you feel sad, and asks thoughtful follow-ups.',
    },
  ],
};

export const SettingsView: React.FC<SettingsViewProps> = ({
  user,
  isSyncing,
  clientId,
  settings,
  voicePrefs,
  themePrefs,
  schedule,
  characters,
  messagesByChar,
  memoriesByChar,
  styleProfilesByChar,
  matureModeEnabled,
  initialSection = 'all',
  initialStyleCharId = 'male',
  onUpdateSettings,
  onToggleMatureMode,
  onUpdateCharacter,
  onUpdateVoicePrefs,
  onUpdateThemePrefs,
  onUpdateSchedule,
  onTriggerProactive,
  onOpenMemories,
  onSaveStyleProfile,
  onToggleStyleProfile,
  onDeleteStyleProfile,
  onClearChat,
  onClearMemories,
  onSignIn,
  onSignOut,
  onManualSync,
  onNotify,
}) => {
  const [activeSection, setActiveSection] = useState<SettingsSection>(initialSection);
  const [confirmMatureMode, setConfirmMatureMode] = useState(false);

  useEffect(() => {
    if (initialSection === 'whatsapp') {
      setActiveSection('whatsapp');
    }
  }, [initialSection]);

  // Personal & language draft
  const [userName, setUserName] = useState(settings.userName);
  const [preferredLanguage, setPreferredLanguage] = useState<PreferredLanguage>(
    settings.preferredLanguage
  );
  const [voiceLanguage, setVoiceLanguage] = useState<VoiceLanguage>(settings.voiceLanguage);
  const [savingUserPrefs, setSavingUserPrefs] = useState(false);

  // Character drafts (Male & Female edited directly in Settings)
  const [charDrafts, setCharDrafts] = useState<Record<CharacterId, CharacterProfile>>(characters);
  const [savingChar, setSavingChar] = useState<CharacterId | null>(null);
  const [uploadingPhotoFor, setUploadingPhotoFor] = useState<CharacterId | null>(null);
  const malePhotoInputRef = useRef<HTMLInputElement | null>(null);
  const femalePhotoInputRef = useRef<HTMLInputElement | null>(null);

  // Schedule & Web Push state
  const [draftSchedule, setDraftSchedule] = useState<ScheduleSettings>(schedule);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [pushStatus, setPushStatus] = useState<PushSupportStatus | null>(null);
  const [togglingPush, setTogglingPush] = useState(false);
  const [pushFeedback, setPushFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [testingChar, setTestingChar] = useState<CharacterId | null>(null);
  const [bypassQuietForTest, setBypassQuietForTest] = useState(false);
  const [showSetupGuide, setShowSetupGuide] = useState(false);
  const [copiedTickUrl, setCopiedTickUrl] = useState(false);
  const [schedulerStatus, setSchedulerStatus] = useState<{
    notificationsPaused: boolean;
    quietHoursActive: boolean;
    minutesUntilQuietEnd: number;
    pushSubscriptionsCount: number;
    sentToday: Record<CharacterId, number>;
    smartState: Record<CharacterId, string>;
    goodMorningSentToday: Record<CharacterId, boolean>;
    goodNightSentToday: Record<CharacterId, boolean>;
  } | null>(null);

  // Confirmations for destructive actions
  const [confirmClearChat, setConfirmClearChat] = useState<CharacterId | null>(null);
  const [confirmClearMem, setConfirmClearMem] = useState<CharacterId | null>(null);

  const voiceSupport = useBrowserVoices();

  useEffect(() => {
    setUserName(settings.userName);
    setPreferredLanguage(settings.preferredLanguage);
    setVoiceLanguage(settings.voiceLanguage);
  }, [settings]);

  useEffect(() => {
    setCharDrafts(characters);
  }, [characters]);

  useEffect(() => {
    setDraftSchedule(schedule);
  }, [schedule]);

  const refreshPushStatus = useCallback(async () => {
    const status = await getPushStatus();
    setPushStatus(status);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(`/api/scheduler/status?clientId=${encodeURIComponent(clientId)}`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (res.ok) {
        const data = (await res.json()) as {
          status?: {
            notificationsPaused?: boolean;
            quietHoursActive: boolean;
            minutesUntilQuietEnd: number;
            pushSubscriptionsCount: number;
            characters: Record<
              CharacterId,
              {
                sentToday: number;
                smartState?: string;
                goodMorningSentToday?: boolean;
                goodNightSentToday?: boolean;
              }
            >;
          } | null;
        };
        if (data.status) {
          setSchedulerStatus({
            notificationsPaused: Boolean(data.status.notificationsPaused),
            quietHoursActive: data.status.quietHoursActive,
            minutesUntilQuietEnd: data.status.minutesUntilQuietEnd,
            pushSubscriptionsCount: data.status.pushSubscriptionsCount,
            sentToday: {
              male: data.status.characters.male.sentToday || 0,
              female: data.status.characters.female.sentToday || 0,
            },
            smartState: {
              male: data.status.characters.male.smartState || 'normal',
              female: data.status.characters.female.smartState || 'normal',
            },
            goodMorningSentToday: {
              male: Boolean(data.status.characters.male.goodMorningSentToday),
              female: Boolean(data.status.characters.female.goodMorningSentToday),
            },
            goodNightSentToday: {
              male: Boolean(data.status.characters.male.goodNightSentToday),
              female: Boolean(data.status.characters.female.goodNightSentToday),
            },
          });
        }
      }
    } catch {
      // ignore when offline or timed out
    } finally {
      window.clearTimeout(timer);
    }
  }, [clientId]);

  useEffect(() => {
    void refreshPushStatus();
  }, [refreshPushStatus]);

  const showSection = (sec: Exclude<SettingsSection, 'all'>) =>
    activeSection === 'all' || activeSection === sec;

  const handlePhotoUpload = async (cid: CharacterId, file?: File) => {
    if (!file) return;
    setUploadingPhotoFor(cid);
    try {
      const compressed = await compressUploadedPhoto(file);
      const nextChar: CharacterProfile = {
        ...charDrafts[cid],
        photoDataUrl: compressed,
        updatedAt: Date.now(),
      };
      setCharDrafts((prev) => ({ ...prev, [cid]: nextChar }));
      await onUpdateCharacter(nextChar);
      onNotify(`Updated ${nextChar.name}'s avatar`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to process image.');
    } finally {
      setUploadingPhotoFor(null);
    }
  };

  const handleRemoveAvatar = async (cid: CharacterId) => {
    const nextChar: CharacterProfile = {
      ...charDrafts[cid],
      photoDataUrl: null,
      updatedAt: Date.now(),
    };
    setCharDrafts((prev) => ({ ...prev, [cid]: nextChar }));
    await onUpdateCharacter(nextChar);
    onNotify(`Removed ${nextChar.name}'s avatar`);
  };

  const handleSaveCharacter = async (cid: CharacterId) => {
    const draft = charDrafts[cid];
    const cleanName = draft.name.trim().slice(0, FIELD_LIMITS.CHARACTER_NAME_MAX);
    if (!cleanName) {
      onNotify('Friend name cannot be empty.');
      return;
    }

    setSavingChar(cid);
    try {
      const nextChar: CharacterProfile = {
        ...draft,
        name: cleanName,
        statusText: draft.statusText.trim().slice(0, FIELD_LIMITS.STATUS_TEXT_MAX) || 'Online',
        personality:
          draft.personality.trim().slice(0, FIELD_LIMITS.PERSONALITY_MAX) ||
          characters[cid].personality,
        tone: draft.tone.trim().slice(0, FIELD_LIMITS.TONE_MAX) || characters[cid].tone,
        bio: draft.bio.trim().slice(0, FIELD_LIMITS.BIO_MAX),
        updatedAt: Date.now(),
      };
      setCharDrafts((prev) => ({ ...prev, [cid]: nextChar }));
      await onUpdateCharacter(nextChar);
      onNotify(`Saved ${cleanName}'s profile`);
    } finally {
      setSavingChar(null);
    }
  };

  const applyScheduleChange = async (next: ScheduleSettings, showMessage?: string) => {
    setDraftSchedule(next);
    setSavingSchedule(true);
    try {
      await onUpdateSchedule(next);
      await refreshPushStatus();
      if (showMessage) onNotify(showMessage);
    } finally {
      setSavingSchedule(false);
    }
  };

  const updateCharSchedule = (
    cid: CharacterId,
    patch: Partial<CharacterScheduleConfig>,
    commitImmediately = false
  ) => {
    const current = draftSchedule.characters[cid];
    const nextInterval = Math.min(
      720,
      Math.max(15, Math.round(Number(patch.intervalMinutes ?? current.intervalMinutes ?? 60) || 60))
    );
    const minVal = Math.max(
      15,
      Number(patch.minIntervalMinutes ?? current.minIntervalMinutes) || nextInterval
    );
    const rawMax = Number(patch.maxIntervalMinutes ?? current.maxIntervalMinutes) || minVal + 30;
    const maxVal = Math.max(minVal + 10, rawMax);

    const next: ScheduleSettings = {
      ...draftSchedule,
      characters: {
        ...draftSchedule.characters,
        [cid]: {
          ...current,
          ...patch,
          intervalMinutes: nextInterval,
          minIntervalMinutes: minVal,
          maxIntervalMinutes: maxVal,
        },
      },
    };
    setDraftSchedule(next);
    if (commitImmediately) {
      void applyScheduleChange(next);
    }
  };

  const handleToggleWebPush = async () => {
    if (togglingPush) return;
    setTogglingPush(true);
    setPushFeedback(null);

    try {
      if (pushStatus?.isSubscribed) {
        const result = await unsubscribeFromWebPush(clientId);
        if (result.ok) {
          setPushFeedback({ type: 'success', text: 'Push notifications disabled on this device.' });
          onNotify('Web Push notifications disabled');
        } else {
          const msg = result.reason || 'Failed to disable push notifications.';
          setPushFeedback({ type: 'error', text: msg });
          onNotify(msg);
        }
      } else {
        // Call subscribeToWebPush FIRST so Android Chrome keeps the click user gesture for permission.
        const result = await subscribeToWebPush(clientId);
        if (result.ok) {
          setPushFeedback({
            type: 'success',
            text: 'Push notifications enabled on this device.',
          });
          onNotify('Web Push notifications enabled');
          // Sync latest schedule in the background without blocking the push button.
          void Promise.resolve(onUpdateSchedule(draftSchedule)).catch(() => undefined);
        } else {
          const msg = result.reason || 'Failed to enable push notifications.';
          setPushFeedback({ type: 'error', text: msg });
          onNotify(msg);
          setShowSetupGuide(true);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update push notifications.';
      setPushFeedback({ type: 'error', text: msg });
      onNotify(msg);
    } finally {
      // Always clear loading state immediately before any background status refresh.
      setTogglingPush(false);
      void refreshPushStatus();
    }
  };

  const handleTestCheckIn = async (cid: CharacterId) => {
    setTestingChar(cid);
    try {
      await onUpdateSchedule(draftSchedule);
      await onTriggerProactive(cid, bypassQuietForTest);
      await refreshPushStatus();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to send test check-in.');
    } finally {
      setTestingChar(null);
    }
  };

  const handleSaveUserPreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingUserPrefs(true);
    try {
      await onUpdateSettings({
        userName: userName.trim().slice(0, FIELD_LIMITS.USER_NAME_MAX) || 'Friend',
        preferredLanguage,
        voiceLanguage,
      });
      onNotify('Language & voice preferences saved');
    } finally {
      setSavingUserPrefs(false);
    }
  };

  const handleExportBackup = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      settings,
      voicePrefs,
      themePrefs,
      schedule,
      characters: {
        male: { ...characters.male, photoDataUrl: undefined },
        female: { ...characters.female, photoDataUrl: undefined },
      },
      conversations: messagesByChar,
      memories: memoriesByChar,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rira-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify('Backup JSON downloaded');
  };

  const formatScheduleTime = (ts: number | null) => {
    if (!ts) return 'Paused';
    return new Date(ts).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const matchingBrowserVoices = useMemo(() => {
    const filtered = voiceSupport.voices.filter((v) => {
      const l = v.lang.toLowerCase();
      return l.startsWith('bn') || l.startsWith('hi') || l.startsWith('en');
    });
    return filtered.length > 0 ? filtered : voiceSupport.voices;
  }, [voiceSupport.voices]);

  const tickEndpointUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/scheduler/tick`
      : '/api/scheduler/tick';

  return (
    <div className="mx-auto w-full max-w-5xl px-4 pt-6 pb-10 sm:px-6 space-y-6 animate-view-in">
      {/* Page Title */}
      <div>
        <h1 className="font-display text-2xl sm:text-3xl font-bold rira-gradient-text">Settings</h1>
        <p className="mt-1 text-sm text-[#D4C6FC]">
          Manage Male Chat and Female Chat separately — profiles, automatic check-ins, notifications, quiet hours, languages, voice, Midnight Aurora theme, memories, and chat history.
        </p>
      </div>

      {/* Section Filter Controls */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
        {SECTION_TABS.map((tab) => {
          const isActive = activeSection === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveSection(tab.id)}
              className={`min-h-[42px] px-4 rounded-xl text-xs font-semibold transition-all active:scale-[0.97] whitespace-nowrap shrink-0 border ${
                isActive
                  ? 'neon-button border-transparent text-white'
                  : 'border-[#818CF8]/25 bg-[#0D0A26]/85 text-[#D4C6FC] hover:text-white hover:border-[#F472B6]/50'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Male Chat & Female Chat Avatars, Labels & Personalities */}
      {showSection('friends') && (
        <section className="neon-card rounded-3xl p-5 sm:p-6 space-y-5">
          <div>
            <h2 className="font-display text-lg sm:text-xl font-semibold text-white">
              Male Chat &amp; Female Chat — Avatars &amp; Personalities
            </h2>
            <p className="mt-0.5 text-sm text-[#A998C9]">
              Upload separate photos, customize each chat’s personality and tone, and set individual languages.
            </p>
          </div>

          <input
            ref={malePhotoInputRef}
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
            ref={femalePhotoInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              void handlePhotoUpload('female', f);
            }}
          />

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {(['male', 'female'] as CharacterId[]).map((cid) => {
              const draft = charDrafts[cid];
              const fileRef = cid === 'male' ? malePhotoInputRef : femalePhotoInputRef;
              const roleTitle = cid === 'male' ? 'Male Chat' : 'Female Chat';

              return (
                <div
                  key={cid}
                  className="rounded-2xl border border-[#818CF8]/22 bg-[#0B0924]/75 p-4 sm:p-5 space-y-4 flex flex-col justify-between"
                >
                  <div className="space-y-4">
                    {/* Avatar + Upload/Remove */}
                    <div className="flex items-center gap-4">
                      <div className="relative shrink-0">
                        <CharacterAvatar
                          character={draft}
                          size="lg"
                          showOnlineIndicator
                          onUploadClick={() => fileRef.current?.click()}
                        />
                        {uploadingPhotoFor === cid && (
                          <div className="absolute inset-0 rounded-3xl bg-black/75 flex items-center justify-center text-xs font-medium text-[#C084FC]">
                            Saving...
                          </div>
                        )}
                      </div>

                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="text-xs font-semibold text-[#C084FC]">{roleTitle}</div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => fileRef.current?.click()}
                            className="min-h-[42px] px-3.5 rounded-xl border border-[#A855F7]/40 bg-[#18052B] hover:bg-[#23083D] text-xs font-medium text-white inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
                          >
                            {draft.photoDataUrl ? (
                              <Camera className="w-3.5 h-3.5 text-[#C084FC]" />
                            ) : (
                              <Upload className="w-3.5 h-3.5 text-[#C084FC]" />
                            )}
                            <span>{draft.photoDataUrl ? 'Change Avatar' : 'Upload Avatar'}</span>
                          </button>

                          {draft.photoDataUrl && (
                            <button
                              type="button"
                              onClick={() => void handleRemoveAvatar(cid)}
                              className="min-h-[42px] px-3 rounded-xl border border-[#A855F7]/20 bg-[#050505] hover:border-rose-500/40 text-xs font-medium text-[#C4B5FD] hover:text-rose-200 inline-flex items-center gap-1.5 transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Remove</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Name & Online Status */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="block">
                        <span className="block text-[11px] font-medium text-[#C4B5FD] mb-1">
                          Character Name
                        </span>
                        <input
                          type="text"
                          maxLength={FIELD_LIMITS.CHARACTER_NAME_MAX}
                          value={draft.name}
                          onChange={(e) =>
                            setCharDrafts((prev) => ({
                              ...prev,
                              [cid]: { ...prev[cid], name: e.target.value },
                            }))
                          }
                          className="w-full min-h-[44px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3.5 text-sm text-white focus:outline-none focus:border-[#A855F7]"
                        />
                      </label>

                      <label className="block">
                        <span className="block text-[11px] font-medium text-[#C4B5FD] mb-1">
                          Status Label
                        </span>
                        <input
                          type="text"
                          maxLength={FIELD_LIMITS.STATUS_TEXT_MAX}
                          value={draft.statusText}
                          onChange={(e) =>
                            setCharDrafts((prev) => ({
                              ...prev,
                              [cid]: { ...prev[cid], statusText: e.target.value },
                            }))
                          }
                          className="w-full min-h-[44px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3.5 text-sm text-white focus:outline-none focus:border-[#A855F7]"
                        />
                      </label>
                    </div>

                    {/* Personality Presets */}
                    <div className="space-y-1.5">
                      <span className="block text-[11px] font-medium text-[#C4B5FD]">
                        Quick Personality Presets
                      </span>
                      <div className="flex flex-wrap gap-2">
                        {PERSONALITY_PRESETS[cid].map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() =>
                              setCharDrafts((prev) => ({
                                ...prev,
                                [cid]: {
                                  ...prev[cid],
                                  tone: preset.tone,
                                  personality: preset.personality,
                                },
                              }))
                            }
                            className="min-h-[38px] px-3 rounded-xl border border-[#A855F7]/30 bg-[#140524] hover:border-[#A855F7] text-xs font-medium text-[#E9D5FF] transition-colors whitespace-nowrap"
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Tone */}
                    <label className="block">
                      <span className="block text-[11px] font-medium text-[#C4B5FD] mb-1">
                        Tone
                      </span>
                      <input
                        type="text"
                        maxLength={FIELD_LIMITS.TONE_MAX}
                        value={draft.tone}
                        onChange={(e) =>
                          setCharDrafts((prev) => ({
                            ...prev,
                            [cid]: { ...prev[cid], tone: e.target.value },
                          }))
                        }
                        className="w-full min-h-[44px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3.5 text-sm text-white focus:outline-none focus:border-[#A855F7]"
                      />
                    </label>

                    {/* Personality */}
                    <label className="block">
                      <span className="block text-[11px] font-medium text-[#C4B5FD] mb-1">
                        Personality
                      </span>
                      <textarea
                        rows={3}
                        maxLength={FIELD_LIMITS.PERSONALITY_MAX}
                        value={draft.personality}
                        onChange={(e) =>
                          setCharDrafts((prev) => ({
                            ...prev,
                            [cid]: { ...prev[cid], personality: e.target.value },
                          }))
                        }
                        className="w-full rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-[#A855F7]"
                      />
                    </label>

                    {/* Character Language */}
                    <label className="block">
                      <span className="block text-[11px] font-medium text-[#C4B5FD] mb-1">
                        Character Language Preference
                      </span>
                      <select
                        value={draft.preferredLanguage}
                        onChange={(e) =>
                          setCharDrafts((prev) => ({
                            ...prev,
                            [cid]: {
                              ...prev[cid],
                              preferredLanguage: e.target.value as PreferredLanguage,
                            },
                          }))
                        }
                        className="w-full min-h-[44px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3.5 text-sm text-white focus:outline-none focus:border-[#A855F7]"
                      >
                        {LANGUAGE_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value} className="bg-[#0A0312]">
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    {/* Romantic & Playful Flirting Intensity */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-[#C4B5FD]">
                          Romantic &amp; Flirting Intensity
                        </span>
                        <span className="text-[10px] font-medium text-[#E879F9] capitalize">
                          {draft.romanceIntensity ?? 'playful'}
                        </span>
                      </div>
                      <div className="grid grid-cols-4 gap-1.5">
                        {ROMANCE_INTENSITY_OPTIONS.map((opt) => {
                          const selected = (draft.romanceIntensity ?? 'playful') === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() =>
                                setCharDrafts((prev) => ({
                                  ...prev,
                                  [cid]: {
                                    ...prev[cid],
                                    romanceIntensity: opt.value as RomanceIntensity,
                                  },
                                }))
                              }
                              className={`min-h-[38px] px-2 rounded-xl border text-[11px] font-semibold transition-all ${
                                selected
                                  ? 'border-[#C084FC] bg-[#24073E] text-white shadow-[0_0_12px_rgba(192,132,252,0.28)]'
                                  : 'border-[#A855F7]/20 bg-[#050505] text-[#A998C9] hover:border-[#A855F7]/50 hover:text-white'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                      <p className="text-[11px] text-[#A998C9]">
                        {
                          ROMANCE_INTENSITY_OPTIONS.find(
                            (o) => o.value === (draft.romanceIntensity ?? 'playful')
                          )?.description
                        }
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={savingChar === cid}
                    onClick={() => void handleSaveCharacter(cid)}
                    className="w-full min-h-[44px] px-4 rounded-xl neon-button text-sm font-semibold text-white disabled:opacity-60"
                  >
                    {savingChar === cid ? `Saving ${draft.name}...` : `Save ${draft.name}'s Settings`}
                  </button>
                </div>
              );
            })}
          </div>

          {/* Optional 18+ Mature Conversation Mode (Private, Device-Local) */}
          <div className="rounded-2xl border border-[#A855F7]/25 bg-[#0A0312] p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-xl bg-[#18052B] border border-[#A855F7]/35 flex items-center justify-center shrink-0">
                  <ShieldCheck
                    className={`w-5 h-5 ${matureModeEnabled ? 'text-[#E879F9]' : 'text-[#C084FC]'}`}
                  />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white flex flex-wrap items-center gap-2">
                    <span>18+ Mature Conversation Mode</span>
                    <span
                      className={`text-xs font-medium ${
                        matureModeEnabled ? 'text-[#E879F9]' : 'text-[#A998C9]'
                      }`}
                    >
                      {matureModeEnabled ? 'ON' : 'OFF'}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-[#A998C9] leading-relaxed">
                    Optional mode for consenting adults (18+) covering adult relationships, intimacy, sexual wellness, bold romantic flirting, and mature romantic roleplay. Stored privately on this device only.
                  </p>
                </div>
              </div>

              {matureModeEnabled ? (
                <button
                  type="button"
                  role="switch"
                  aria-checked={true}
                  onClick={() => {
                    setConfirmMatureMode(false);
                    onToggleMatureMode(false);
                  }}
                  className="min-h-[42px] px-4 rounded-xl text-xs font-semibold border border-[#E879F9]/55 bg-[#24073E] text-white hover:bg-[#310A54] transition-all shrink-0 whitespace-nowrap"
                >
                  Turn Off
                </button>
              ) : (
                <button
                  type="button"
                  role="switch"
                  aria-checked={false}
                  onClick={() => setConfirmMatureMode(true)}
                  className="min-h-[42px] px-4 rounded-xl text-xs font-semibold border border-[#A855F7]/35 bg-[#140524] text-[#E9D5FF] hover:border-[#E879F9]/60 hover:text-white transition-all shrink-0 whitespace-nowrap"
                >
                  Enable (18+)
                </button>
              )}
            </div>

            {!matureModeEnabled && confirmMatureMode && (
              <div className="pt-3 border-t border-[#A855F7]/15 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-xs text-[#D8CCF5] leading-relaxed">
                  Please confirm you are 18 or older. Consenting adults only — consent is never assumed, existing chat personalities stay unchanged, and sensitive details are kept private.
                </p>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setConfirmMatureMode(false)}
                    className="min-h-[40px] px-3.5 rounded-xl border border-[#A855F7]/25 bg-[#050505] text-xs font-medium text-[#C4B5FD] hover:text-white transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmMatureMode(false);
                      onToggleMatureMode(true);
                    }}
                    className="min-h-[40px] px-4 rounded-xl neon-button text-xs font-semibold text-white whitespace-nowrap"
                  >
                    Confirm 18+ &amp; Turn On
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* WhatsApp Chat Style Import */}
      {showSection('whatsapp') && (
        <WhatsAppImportCard
          characters={characters}
          styleProfilesByChar={styleProfilesByChar}
          initialCharacterId={initialStyleCharId}
          onSaveStyleProfile={onSaveStyleProfile}
          onToggleStyleProfile={onToggleStyleProfile}
          onDeleteStyleProfile={onDeleteStyleProfile}
          onNotify={onNotify}
        />
      )}

      {/* 5–7: Automatic Messaging, Notifications & Quiet Hours */}
      {showSection('schedule') && (
        <section className="neon-card rounded-3xl p-5 sm:p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3.5">
              <div className="h-11 w-11 rounded-2xl bg-[#18052B] border border-[#A855F7]/45 flex items-center justify-center shrink-0">
                <Sparkles className="w-5 h-5 text-[#C084FC]" />
              </div>
              <div>
                <h2 className="font-display text-lg font-semibold text-white">
                  Automatic Messaging, Notifications &amp; Quiet Hours
                </h2>
                <p className="mt-0.5 text-sm text-[#C4B5FD]">
                  Configure autonomous server-side check-ins, real Web Push alerts, frequency, and strict quiet hours.
                </p>
              </div>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={draftSchedule.autoMessagesEnabled}
              onClick={() =>
                void applyScheduleChange(
                  {
                    ...draftSchedule,
                    autoMessagesEnabled: !draftSchedule.autoMessagesEnabled,
                  },
                  !draftSchedule.autoMessagesEnabled
                    ? 'Automatic messaging enabled'
                    : 'Automatic messaging turned off'
                )
              }
              className={`min-h-[44px] px-4 rounded-xl text-xs font-semibold transition-all shrink-0 border ${
                draftSchedule.autoMessagesEnabled
                  ? 'neon-button border-transparent text-white'
                  : 'border-[#A855F7]/30 bg-[#050505] text-[#A998C9] hover:text-white'
              }`}
            >
              {draftSchedule.autoMessagesEnabled ? 'Auto-Messages: ON' : 'Auto-Messages: OFF'}
            </button>
          </div>

          {/* Web Push Notification Settings */}
          <div className="rounded-2xl border border-[#A855F7]/25 bg-[#0A0312] p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-xl bg-[#18052B] border border-[#A855F7]/35 flex items-center justify-center shrink-0">
                  {pushStatus?.isSubscribed ? (
                    <Bell className="w-5 h-5 text-[#4ADE80]" />
                  ) : (
                    <BellOff className="w-5 h-5 text-[#C084FC]" />
                  )}
                </div>
                <div>
                  <div className="text-sm font-semibold text-white flex flex-wrap items-center gap-2">
                    <span>Push Notifications</span>
                    <span
                      className={`text-xs font-medium ${
                        draftSchedule.notificationsPaused
                          ? 'text-amber-300'
                          : pushStatus?.isSubscribed
                            ? 'text-[#4ADE80]'
                            : pushStatus?.permission === 'denied'
                              ? 'text-rose-300'
                              : 'text-[#C084FC]'
                      }`}
                    >
                      {draftSchedule.notificationsPaused
                        ? 'Paused'
                        : pushStatus?.isSubscribed
                          ? 'Active on this device'
                          : pushStatus?.needsIOSHomeScreenInstall
                            ? 'Install PWA first on iOS'
                            : pushStatus?.permission === 'denied'
                              ? 'Blocked in browser'
                              : pushStatus?.supported === false
                                ? 'Unsupported in browser'
                                : 'Off'}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-[#A998C9] leading-relaxed">
                    {draftSchedule.notificationsPaused
                      ? 'Notifications are paused — check-ins still save quietly inside your chats until you resume.'
                      : 'Receive real background notifications when your friends text first (free self-hosted VAPID Web Push).'}
                  </p>
                  {pushFeedback && (
                    <p
                      className={`mt-1 text-xs leading-relaxed ${
                        pushFeedback.type === 'success' ? 'text-[#4ADE80]' : 'text-rose-300'
                      }`}
                    >
                      {pushFeedback.text}
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    void applyScheduleChange(
                      {
                        ...draftSchedule,
                        notificationsPaused: !draftSchedule.notificationsPaused,
                      },
                      !draftSchedule.notificationsPaused
                        ? 'Notifications paused — messages save quietly in chat'
                        : 'Notifications resumed'
                    )
                  }
                  className={`min-h-[44px] px-3.5 rounded-xl text-xs font-semibold transition-all whitespace-nowrap border ${
                    draftSchedule.notificationsPaused
                      ? 'border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                      : 'border-[#A855F7]/30 bg-[#140524] text-[#E9D5FF] hover:border-[#A855F7]/60'
                  }`}
                >
                  {draftSchedule.notificationsPaused ? 'Resume Notifications' : 'Pause Notifications'}
                </button>

                <button
                  type="button"
                  onClick={() => setShowSetupGuide((v) => !v)}
                  className="min-h-[44px] px-3 rounded-xl border border-[#A855F7]/30 bg-[#140524] hover:bg-[#18052B] text-xs font-medium text-[#E9D5FF] inline-flex items-center gap-1.5"
                >
                  <HelpCircle className="w-4 h-4 text-[#C084FC]" />
                  <span>Setup Guide</span>
                </button>

                <button
                  type="button"
                  disabled={togglingPush || pushStatus?.supported === false}
                  onClick={() => void handleToggleWebPush()}
                  className={`min-h-[44px] px-4 rounded-xl text-xs font-semibold transition-all disabled:opacity-50 whitespace-nowrap ${
                    pushStatus?.isSubscribed
                      ? 'border border-[#A855F7]/35 bg-[#18052B] text-[#E9D5FF] hover:border-rose-400/50'
                      : 'neon-button text-white'
                  }`}
                >
                  {togglingPush
                    ? 'Updating...'
                    : pushStatus?.isSubscribed
                      ? 'Disable Push'
                      : 'Enable Push'}
                </button>
              </div>
            </div>

            {showSetupGuide && (
              <div className="pt-3 border-t border-[#A855F7]/15 text-xs text-[#D8CCF5] space-y-2.5 leading-relaxed">
                <p>
                  <strong className="text-white">1. Browser Push Permission:</strong> Tap{' '}
                  <span className="text-[#C084FC]">Enable Push</span> and allow notifications so messages arrive even when the website is closed.
                </p>
                <p>
                  <strong className="text-white">2. iPhone / iPad Safari:</strong> Tap{' '}
                  <span className="text-[#C084FC]">Share → Add to Home Screen</span> first, then open the installed app and enable Push.
                </p>
                <div className="space-y-1.5">
                  <p>
                    <strong className="text-white">3. Keep Hourly Check-Ins Awake (Free Options):</strong> On free hosts that sleep when idle, add a free cron ping every 5–15 min using{' '}
                    <span className="text-[#C084FC]">cron-job.org</span>, <span className="text-[#C084FC]">UptimeRobot</span>, or a <span className="text-[#C084FC]">GitHub Actions</span> schedule hitting:
                  </p>
                  <div className="flex items-center gap-2 rounded-xl border border-[#A855F7]/25 bg-[#050505] px-3 py-2">
                    <code className="text-[11px] text-[#C084FC] break-all flex-1 min-w-0">
                      {tickEndpointUrl}
                    </code>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard
                          ?.writeText(tickEndpointUrl)
                          .then(() => {
                            setCopiedTickUrl(true);
                            onNotify('Copied scheduler tick URL');
                            setTimeout(() => setCopiedTickUrl(false), 1800);
                          })
                          .catch(() => onNotify('Could not copy URL automatically'));
                      }}
                      className="px-2.5 py-1.5 rounded-lg border border-[#A855F7]/35 bg-[#18052B] hover:bg-[#23083D] text-[11px] font-medium text-white inline-flex items-center gap-1 shrink-0"
                    >
                      {copiedTickUrl ? (
                        <>
                          <Check className="w-3 h-3 text-[#4ADE80]" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3 text-[#C084FC]" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
                <p className="text-[11px] text-[#A998C9]">
                  <strong>Free-tier note:</strong> All scheduling and Web Push use free self-hosted VAPID keys and the server&apos;s persistent schedule store (no paid billing). If a sleeping container restarts without persistent disk, re-opening the app automatically re-syncs your saved schedules.
                </p>
              </div>
            )}
          </div>

          {/* Quiet Hours & Frequency */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-2xl border border-[#A855F7]/25 bg-[#0A0312] p-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-white font-semibold text-sm">
                  <Moon className="w-4 h-4 text-[#C084FC]" />
                  <span>Quiet Hours</span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draftSchedule.quietHoursEnabled}
                  onClick={() =>
                    void applyScheduleChange(
                      {
                        ...draftSchedule,
                        quietHoursEnabled: !draftSchedule.quietHoursEnabled,
                      },
                      !draftSchedule.quietHoursEnabled
                        ? 'Quiet hours enabled — check-ins pause during this window'
                        : 'Quiet hours disabled — hourly check-ins run 24/7'
                    )
                  }
                  className={`min-h-[38px] px-3 rounded-xl text-xs font-semibold transition-all border ${
                    draftSchedule.quietHoursEnabled
                      ? 'border-[#A855F7] bg-[#18052B] text-[#C084FC] shadow-[0_0_12px_rgba(var(--accent-rgb),0.25)]'
                      : 'border-[#A855F7]/25 bg-[#050505] text-[#4ADE80] hover:border-[#A855F7]/50'
                  }`}
                >
                  {draftSchedule.quietHoursEnabled ? 'Enabled' : 'Off'}
                </button>
              </div>
              <p className="text-xs text-[#A998C9]">
                {draftSchedule.quietHoursEnabled
                  ? `Automatic check-ins pause only during ${draftSchedule.quietStart}–${draftSchedule.quietEnd} (${draftSchedule.timezone}).`
                  : `Quiet hours are off — automatic check-ins stay active every hour (${draftSchedule.timezone}).`}
              </p>
              <div
                className={`grid grid-cols-2 gap-3 transition-opacity ${
                  draftSchedule.quietHoursEnabled ? 'opacity-100' : 'opacity-45 pointer-events-none'
                }`}
              >
                <label className="block">
                  <span className="block text-[11px] font-medium text-[#C4B5FD] mb-1">Start</span>
                  <input
                    type="time"
                    disabled={!draftSchedule.quietHoursEnabled}
                    value={draftSchedule.quietStart}
                    onChange={(e) =>
                      setDraftSchedule((prev) => ({ ...prev, quietStart: e.target.value }))
                    }
                    className="w-full min-h-[44px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3 text-sm text-white font-mono-num focus:outline-none focus:border-[#A855F7] disabled:opacity-45"
                  />
                </label>
                <label className="block">
                  <span className="block text-[11px] font-medium text-[#C4B5FD] mb-1">End</span>
                  <input
                    type="time"
                    disabled={!draftSchedule.quietHoursEnabled}
                    value={draftSchedule.quietEnd}
                    onChange={(e) =>
                      setDraftSchedule((prev) => ({ ...prev, quietEnd: e.target.value }))
                    }
                    className="w-full min-h-[44px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3 text-sm text-white font-mono-num focus:outline-none focus:border-[#A855F7] disabled:opacity-45"
                  />
                </label>
              </div>
            </div>

            <div className="rounded-2xl border border-[#A855F7]/25 bg-[#0A0312] p-4 space-y-2.5">
              <div className="flex items-center gap-2 text-white font-semibold text-sm">
                <Clock className="w-4 h-4 text-[#C084FC]" />
                <span>Notification Frequency</span>
              </div>
              <div className="space-y-2">
                {FREQUENCY_OPTIONS.map((opt) => {
                  const selected = draftSchedule.notificationFrequency === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        void applyScheduleChange({
                          ...draftSchedule,
                          notificationFrequency: opt.value as NotificationFrequency,
                        })
                      }
                      className={`w-full text-left rounded-xl border px-3.5 py-2.5 transition-all ${
                        selected
                          ? 'border-[#A855F7] bg-[#18052B] shadow-[0_0_16px_rgba(var(--accent-rgb),0.3)]'
                          : 'border-[#A855F7]/20 bg-[#050505] hover:border-[#A855F7]/45'
                      }`}
                    >
                      <div className="text-xs font-semibold text-white">{opt.label}</div>
                      <div className="text-[11px] text-[#A998C9] mt-0.5">{opt.description}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Separate Schedule Controls for Male Chat & Female Chat */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {(['male', 'female'] as CharacterId[]).map((cid) => {
              const char = characters[cid];
              const charSched = draftSchedule.characters[cid];
              const isActive = draftSchedule.autoMessagesEnabled && charSched.enabled;

              return (
                <div
                  key={cid}
                  className="rounded-2xl border border-[#A855F7]/30 bg-[#0A0312] p-4 space-y-4 flex flex-col justify-between"
                >
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <CharacterAvatar character={char} size="md" showOnlineIndicator />
                        <div className="min-w-0">
                          <div className="font-display font-semibold text-white truncate">
                            {cid === 'male' ? 'Male Chat' : 'Female Chat'}
                          </div>
                          <div className="text-xs text-[#A998C9]">
                            Check-in Schedule
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={charSched.enabled}
                        onClick={() =>
                          updateCharSchedule(cid, { enabled: !charSched.enabled }, true)
                        }
                        className={`min-h-[38px] px-3 rounded-xl text-xs font-semibold border transition-colors shrink-0 ${
                          charSched.enabled
                            ? 'border-[#A855F7] bg-[#18052B] text-[#E9D5FF]'
                            : 'border-[#A855F7]/25 bg-[#050505] text-[#8C7CA8]'
                        }`}
                      >
                        {charSched.enabled ? 'Active' : 'Paused'}
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      {SLOT_LABELS.map((slot) => {
                        const enabled = charSched[slot.key];
                        return (
                          <button
                            key={slot.key}
                            type="button"
                            onClick={() =>
                              updateCharSchedule(cid, { [slot.key]: !enabled }, true)
                            }
                            className={`min-h-[42px] px-3 py-1.5 rounded-xl border text-left transition-all ${
                              enabled
                                ? 'border-[#A855F7]/65 bg-[#18052B] text-white'
                                : 'border-[#A855F7]/15 bg-[#050505] text-[#7D6D9E]'
                            }`}
                          >
                            <div className="text-xs font-medium">{slot.label}</div>
                            <div className="text-[10px] opacity-80 font-mono-num">{slot.hint}</div>
                          </button>
                        );
                      })}
                    </div>

                    {/* Interval Control (Default: 60m Exact Hourly) */}
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-[#C4B5FD]">
                          Check-in Interval
                        </span>
                        <div className="inline-flex rounded-lg border border-[#A855F7]/25 bg-[#050505] p-0.5">
                          {(
                            [
                              { fixed: true, label: 'Exact' },
                              { fixed: false, label: 'Random' },
                            ] as const
                          ).map((mode) => (
                            <button
                              key={mode.label}
                              type="button"
                              onClick={() =>
                                updateCharSchedule(cid, { fixedIntervalMode: mode.fixed }, true)
                              }
                              className={`px-2 py-1 rounded-md text-[10px] font-semibold transition-colors ${
                                charSched.fixedIntervalMode === mode.fixed
                                  ? 'bg-[#A855F7] text-white'
                                  : 'text-[#A998C9] hover:text-white'
                              }`}
                            >
                              {mode.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {charSched.fixedIntervalMode ? (
                        <div className="space-y-2">
                          <div className="flex flex-wrap gap-1.5">
                            {INTERVAL_PRESETS.map((preset) => {
                              const active = (charSched.intervalMinutes || 60) === preset.value;
                              return (
                                <button
                                  key={preset.value}
                                  type="button"
                                  onClick={() =>
                                    updateCharSchedule(
                                      cid,
                                      { intervalMinutes: preset.value, fixedIntervalMode: true },
                                      true
                                    )
                                  }
                                  className={`min-h-[34px] px-2.5 rounded-lg border text-xs font-mono-num font-medium transition-colors ${
                                    active
                                      ? 'border-[#A855F7] bg-[#18052B] text-white'
                                      : 'border-[#A855F7]/20 bg-[#050505] text-[#C4B5FD] hover:border-[#A855F7]/50'
                                  }`}
                                >
                                  {preset.label}
                                </button>
                              );
                            })}
                          </div>
                          <label className="flex items-center justify-between gap-3 rounded-xl border border-[#A855F7]/20 bg-[#050505] px-3 py-2">
                            <span className="text-[11px] text-[#A998C9]">Custom (minutes)</span>
                            <input
                              type="number"
                              min={15}
                              max={720}
                              value={charSched.intervalMinutes || 60}
                              onChange={(e) =>
                                updateCharSchedule(cid, {
                                  intervalMinutes: Number(e.target.value),
                                })
                              }
                              className="w-20 rounded-lg border border-[#A855F7]/30 bg-[#0A0312] px-2 py-1 text-right text-sm text-white font-mono-num focus:outline-none focus:border-[#A855F7]"
                            />
                          </label>
                        </div>
                      ) : (
                        <div className="grid grid-cols-2 gap-3">
                          <label className="block">
                            <span className="block text-[11px] font-medium text-[#C4B5FD] mb-1">
                              Min Gap (mins)
                            </span>
                            <input
                              type="number"
                              min={15}
                              max={720}
                              value={charSched.minIntervalMinutes}
                              onChange={(e) =>
                                updateCharSchedule(cid, {
                                  minIntervalMinutes: Number(e.target.value),
                                })
                              }
                              className="w-full min-h-[42px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3 text-sm text-white font-mono-num focus:outline-none focus:border-[#A855F7]"
                            />
                          </label>
                          <label className="block">
                            <span className="block text-[11px] font-medium text-[#C4B5FD] mb-1">
                              Max Gap (mins)
                            </span>
                            <input
                              type="number"
                              min={25}
                              max={1440}
                              value={charSched.maxIntervalMinutes}
                              onChange={(e) =>
                                updateCharSchedule(cid, {
                                  maxIntervalMinutes: Number(e.target.value),
                                })
                              }
                              className="w-full min-h-[42px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3 text-sm text-white font-mono-num focus:outline-none focus:border-[#A855F7]"
                            />
                          </label>
                        </div>
                      )}
                    </div>

                    <div className="rounded-xl border border-[#A855F7]/15 bg-[#050505] px-3 py-2.5 text-[11px] text-[#A998C9] space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span>Next check-in:</span>
                        <span className="font-mono-num text-[#E9D5FF]">
                          {isActive ? formatScheduleTime(charSched.nextScheduledAt) : 'Paused'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span>Last sent:</span>
                        <span className="font-mono-num text-[#C4B5FD]">
                          {charSched.lastSentAt ? formatScheduleTime(charSched.lastSentAt) : 'None yet'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span>Sent today:</span>
                        <span className="font-mono-num text-[#C4B5FD]">
                          {schedulerStatus?.sentToday[cid] ?? 0}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span>Smart status:</span>
                        <span
                          className={`font-medium ${
                            schedulerStatus?.quietHoursActive
                              ? 'text-amber-300'
                              : schedulerStatus?.smartState[cid] === 'thoughtful_support'
                                ? 'text-[#C084FC]'
                                : 'text-[#4ADE80]'
                          }`}
                        >
                          {schedulerStatus?.quietHoursActive
                            ? 'Paused (quiet hours)'
                            : schedulerStatus?.smartState[cid] === 'thoughtful_support'
                              ? 'Thoughtful care mode'
                              : schedulerStatus?.smartState[cid] === 'awaiting_reply'
                                ? 'Active (gentle check-in)'
                                : 'Active'}
                        </span>
                      </div>
                      {(schedulerStatus?.goodMorningSentToday[cid] ||
                        schedulerStatus?.goodNightSentToday[cid]) && (
                        <div className="flex items-center justify-between gap-2">
                          <span>Daily greetings:</span>
                          <span className="text-[#C4B5FD]">
                            {[
                              schedulerStatus.goodMorningSentToday[cid] ? 'Morning sent' : '',
                              schedulerStatus.goodNightSentToday[cid] ? 'Night sent' : '',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={testingChar === cid}
                    onClick={() => void handleTestCheckIn(cid)}
                    className="w-full min-h-[44px] px-4 rounded-xl border border-[#A855F7]/40 bg-[#18052B] hover:bg-[#23083D] text-xs font-semibold text-white inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-55"
                  >
                    <Send className="w-3.5 h-3.5 text-[#C084FC]" />
                    <span>
                      {testingChar === cid
                        ? `Generating ${char.name}'s message...`
                        : `Trigger ${char.name}'s Check-in Now`}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-[#C4B5FD] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={bypassQuietForTest}
                onChange={(e) => setBypassQuietForTest(e.target.checked)}
                className="h-4 w-4 accent-[#A855F7] rounded"
              />
              <span>Allow manual test button during quiet hours</span>
            </label>

            <button
              type="button"
              disabled={savingSchedule}
              onClick={() => void applyScheduleChange(draftSchedule, 'Schedule settings saved & synced')}
              className="min-h-[44px] px-5 rounded-xl neon-button text-sm font-semibold text-white disabled:opacity-60 shrink-0"
            >
              {savingSchedule ? 'Syncing Schedule...' : 'Save Schedule Settings'}
            </button>
          </div>
        </section>
      )}

      {/* 8–9: Language Selection & Voice Settings */}
      {showSection('voice') && (
        <form
          onSubmit={handleSaveUserPreferences}
          className="neon-card rounded-3xl p-5 sm:p-6 space-y-5"
        >
          <div className="flex items-center gap-2.5 text-white font-display text-lg font-semibold">
            <Languages className="w-5 h-5 text-[#A855F7]" />
            <h2>Language &amp; Voice Settings</h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block">
              <span className="block text-xs font-medium text-[#C4B5FD] mb-1.5">
                Your Name / Nickname
              </span>
              <input
                type="text"
                maxLength={FIELD_LIMITS.USER_NAME_MAX}
                value={userName}
                onChange={(e) => setUserName(e.target.value)}
                placeholder="What should your friends call you?"
                className="w-full min-h-[44px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3.5 text-sm text-white focus:outline-none focus:border-[#A855F7]"
              />
            </label>

            <label className="block">
              <span className="block text-xs font-medium text-[#C4B5FD] mb-1.5">
                Default Reply Language
              </span>
              <select
                value={preferredLanguage}
                onChange={(e) => setPreferredLanguage(e.target.value as PreferredLanguage)}
                className="w-full min-h-[44px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3.5 text-sm text-white focus:outline-none focus:border-[#A855F7]"
              >
                {LANGUAGE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value} className="bg-[#0A0312]">
                    {opt.label} — {opt.hint}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Speech-to-Text & Voice Playback Controls */}
          <div className="pt-3 border-t border-[#A855F7]/15 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <Volume2 className="w-4 h-4 text-[#C084FC]" />
                <span>Speech-to-Text &amp; Text-to-Speech (Free Browser Speech)</span>
              </div>
              <div className="text-xs text-[#A998C9]">
                English:{' '}
                <strong className={voiceSupport.englishAvailable ? 'text-[#4ADE80]' : 'text-[#C4B5FD]'}>
                  {voiceSupport.englishAvailable ? 'Ready' : 'Default'}
                </strong>
                {' · '}Hindi:{' '}
                <strong className={voiceSupport.hindiAvailable ? 'text-[#4ADE80]' : 'text-[#C4B5FD]'}>
                  {voiceSupport.hindiAvailable ? 'Ready' : 'Fallback'}
                </strong>
                {' · '}Bengali:{' '}
                <strong className={voiceSupport.bengaliAvailable ? 'text-[#4ADE80]' : 'text-amber-300'}>
                  {voiceSupport.bengaliAvailable ? 'Ready' : 'Browser fallback'}
                </strong>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block">
                <span className="block text-xs font-medium text-[#C4B5FD] mb-1.5">
                  Voice Input Recognition Language
                </span>
                <select
                  value={voiceLanguage}
                  onChange={(e) => setVoiceLanguage(e.target.value as VoiceLanguage)}
                  className="w-full min-h-[44px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3.5 text-sm text-white focus:outline-none focus:border-[#A855F7]"
                >
                  {VOICE_LANGUAGE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value} className="bg-[#0A0312]">
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="block text-xs font-medium text-[#C4B5FD] mb-1.5">
                  Voice Playback Speed
                </span>
                <select
                  value={voicePrefs.speechRate}
                  onChange={(e) =>
                    onUpdateVoicePrefs({
                      ...voicePrefs,
                      speechRate: Number(e.target.value),
                    })
                  }
                  className="w-full min-h-[44px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3.5 text-sm text-white font-mono-num focus:outline-none focus:border-[#A855F7]"
                >
                  <option value={0.9} className="bg-[#0A0312]">0.9x (Calm &amp; Slow)</option>
                  <option value={1.0} className="bg-[#0A0312]">1.0x (Natural)</option>
                  <option value={1.15} className="bg-[#0A0312]">1.15x (Upbeat)</option>
                </select>
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <button
                type="button"
                onClick={() =>
                  onUpdateVoicePrefs({
                    ...voicePrefs,
                    autoSpeakInChat: !voicePrefs.autoSpeakInChat,
                  })
                }
                className={`min-h-[44px] px-3.5 rounded-xl border text-left text-xs font-medium transition-colors ${
                  voicePrefs.autoSpeakInChat
                    ? 'border-[#A855F7] bg-[#18052B] text-white'
                    : 'border-[#A855F7]/25 bg-[#050505] text-[#A998C9]'
                }`}
              >
                Auto-Speak in Chat: {voicePrefs.autoSpeakInChat ? 'On' : 'Off'}
              </button>

              <button
                type="button"
                onClick={() =>
                  onUpdateVoicePrefs({
                    ...voicePrefs,
                    autoSpeakInVoiceMode: !voicePrefs.autoSpeakInVoiceMode,
                  })
                }
                className={`min-h-[44px] px-3.5 rounded-xl border text-left text-xs font-medium transition-colors ${
                  voicePrefs.autoSpeakInVoiceMode
                    ? 'border-[#A855F7] bg-[#18052B] text-white'
                    : 'border-[#A855F7]/25 bg-[#050505] text-[#A998C9]'
                }`}
              >
                Auto-Speak in Voice Call: {voicePrefs.autoSpeakInVoiceMode ? 'On' : 'Off'}
              </button>

              <button
                type="button"
                onClick={() =>
                  onUpdateVoicePrefs({
                    ...voicePrefs,
                    handsFreeTurnTaking: !voicePrefs.handsFreeTurnTaking,
                  })
                }
                className={`min-h-[44px] px-3.5 rounded-xl border text-left text-xs font-medium transition-colors ${
                  voicePrefs.handsFreeTurnTaking
                    ? 'border-[#A855F7] bg-[#18052B] text-white'
                    : 'border-[#A855F7]/25 bg-[#050505] text-[#A998C9]'
                }`}
              >
                Hands-Free Listening: {voicePrefs.handsFreeTurnTaking ? 'On' : 'Off'}
              </button>
            </div>

            {/* Separate Browser Voice Selection */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {(['male', 'female'] as CharacterId[]).map((cid) => (
                <label key={cid} className="block">
                  <span className="block text-xs font-medium text-[#C4B5FD] mb-1.5">
                    {cid === 'male' ? 'Male Chat' : 'Female Chat'} Browser Voice
                  </span>
                  <select
                    value={voicePrefs.voiceUriByChar[cid] || ''}
                    onChange={(e) =>
                      onUpdateVoicePrefs({
                        ...voicePrefs,
                        voiceUriByChar: {
                          ...voicePrefs.voiceUriByChar,
                          [cid]: e.target.value || null,
                        },
                      })
                    }
                    className="w-full min-h-[44px] rounded-xl border border-[#A855F7]/30 bg-[#050505] px-3.5 text-xs sm:text-sm text-white focus:outline-none focus:border-[#A855F7]"
                  >
                    <option value="" className="bg-[#0A0312]">
                      Auto-select best {cid === 'male' ? 'male' : 'female'} voice
                    </option>
                    {matchingBrowserVoices.map((v) => (
                      <option key={v.voiceURI} value={v.voiceURI} className="bg-[#0A0312]">
                        {v.name} ({v.lang})
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </div>

          <div className="pt-1 flex justify-end">
            <button
              type="submit"
              disabled={savingUserPrefs}
              className="min-h-[44px] px-5 rounded-xl neon-button text-sm font-semibold text-white disabled:opacity-60"
            >
              {savingUserPrefs ? 'Saving...' : 'Save Language & Name'}
            </button>
          </div>
        </form>
      )}

      {/* 12: Dark Theme Customization (Black & Dark Purple) */}
      {showSection('theme') && (
        <section className="neon-card rounded-3xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="h-11 w-11 rounded-2xl bg-gradient-to-br from-[#1E1B4B] via-[#4C1D95] to-[#831843] border border-[#F472B6]/45 flex items-center justify-center shrink-0">
                <Palette className="w-5 h-5 text-[#F9A8D4]" />
              </div>
              <div>
                <h2 className="font-display text-lg font-semibold text-white">
                  Theme &amp; Neon Glow
                </h2>
                <p className="mt-0.5 text-sm text-[#D4C6FC]">
                  Fine-tune the midnight blue, dark purple, and pink neon palette. Changes apply live and persist across refreshes.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                onUpdateThemePrefs(DEFAULT_THEME_PREFERENCES);
                onNotify('Reset to default Midnight Aurora theme');
              }}
              className="min-h-[40px] px-3.5 rounded-xl border border-[#818CF8]/30 bg-[#0D0A26] hover:bg-[#1A1344] hover:border-[#F472B6]/50 text-xs font-medium text-[#E9D5FF] self-start sm:self-auto transition-colors"
            >
              Reset Default
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {/* Surface Depth */}
            <div className="space-y-2.5">
              <div className="text-xs font-medium text-[#D4C6FC]">Background Atmosphere</div>
              <div className="grid grid-cols-2 gap-2.5">
                {THEME_SURFACE_OPTIONS.map((opt) => {
                  const selected = themePrefs.surface === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        onUpdateThemePrefs({ ...themePrefs, surface: opt.value })
                      }
                      className={`min-h-[58px] p-2.5 rounded-2xl border text-left transition-all flex flex-col justify-between active:scale-[0.98] ${
                        selected
                          ? 'border-[#F472B6]/70 bg-[#18103C] shadow-[0_0_20px_-4px_rgba(236,72,153,0.4)]'
                          : 'border-[#818CF8]/22 bg-[#070618]/85 hover:border-[#C084FC]/50'
                      }`}
                    >
                      <span
                        className="h-4 w-full rounded-md border border-white/15"
                        style={{
                          background: `linear-gradient(90deg, ${opt.bgHex} 0%, ${opt.deepHex} 100%)`,
                        }}
                      />
                      <span className="mt-2 text-xs font-semibold text-white">{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Neon Accent Tone */}
            <div className="space-y-2.5">
              <div className="text-xs font-medium text-[#D4C6FC]">Neon Accent Glow</div>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-2 gap-2.5">
                {THEME_ACCENT_OPTIONS.map((opt) => {
                  const selected = themePrefs.accent === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        onUpdateThemePrefs({ ...themePrefs, accent: opt.value })
                      }
                      className={`min-h-[46px] px-3 rounded-xl border flex items-center gap-2.5 text-left transition-all active:scale-[0.98] ${
                        selected
                          ? 'border-[#F472B6]/70 bg-[#18103C] text-white shadow-[0_0_16px_-4px_rgba(236,72,153,0.35)]'
                          : 'border-[#818CF8]/22 bg-[#070618]/85 text-[#D4C6FC] hover:border-[#C084FC]/50'
                      }`}
                    >
                      <span
                        className="h-4 w-4 rounded-full shrink-0"
                        style={{
                          background: `linear-gradient(135deg, ${opt.accentHex}, ${opt.brightHex})`,
                          boxShadow: `0 0 12px ${opt.accentHex}`,
                        }}
                      />
                      <span className="text-xs font-semibold truncate">{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
            <div className="space-y-2">
              <div className="text-xs font-medium text-[#C4B5FD]">Neon Glow Intensity</div>
              <div className="grid grid-cols-3 gap-2">
                {(['subtle', 'balanced', 'vivid'] as ThemeGlowLevel[]).map((level) => (
                  <button
                    key={level}
                    type="button"
                    onClick={() => onUpdateThemePrefs({ ...themePrefs, glow: level })}
                    className={`min-h-[42px] px-3 rounded-xl border text-xs font-semibold capitalize transition-all ${
                      themePrefs.glow === level
                        ? 'border-[#A855F7] bg-[#18052B] text-white'
                        : 'border-[#A855F7]/20 bg-[#050505] text-[#A998C9]'
                    }`}
                  >
                    {level}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-[#C4B5FD]">Ambient Purple Backdrop</div>
              <button
                type="button"
                onClick={() =>
                  onUpdateThemePrefs({
                    ...themePrefs,
                    ambientAura: !themePrefs.ambientAura,
                  })
                }
                className={`w-full min-h-[42px] px-4 rounded-xl border text-xs font-semibold transition-all ${
                  themePrefs.ambientAura
                    ? 'border-[#A855F7] bg-[#18052B] text-white'
                    : 'border-[#A855F7]/20 bg-[#050505] text-[#A998C9]'
                }`}
              >
                {themePrefs.ambientAura
                  ? 'Purple Radial Aura: Enabled'
                  : 'Pure Flat Black (#050505): Enabled'}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* 10–11: Memory Management, Clear Chat History, Cloud Sync & Backup */}
      {showSection('data') && (
        <div className="space-y-6">
          <section className="neon-card rounded-3xl p-5 sm:p-6 space-y-4">
            <div>
              <h2 className="font-display text-lg font-semibold text-white">
                Memory Management &amp; Clear Chat History
              </h2>
              <p className="mt-0.5 text-sm text-[#A998C9]">
                Male Chat and Female Chat keep completely separate conversations and long-term memories. Manage or clear either chat’s data independently.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {(['male', 'female'] as CharacterId[]).map((cid) => {
                const c = characters[cid];
                const msgCount = (messagesByChar[cid] || []).length;
                const memCount = (memoriesByChar[cid] || []).length;

                return (
                  <div
                    key={cid}
                    className="rounded-2xl border border-[#A855F7]/25 bg-[#0A0312] p-4 space-y-4"
                  >
                    <div className="flex items-center gap-3">
                      <CharacterAvatar character={c} size="md" showOnlineIndicator />
                      <div className="min-w-0">
                        <div className="font-display font-semibold text-white truncate">
                          {c.name}
                        </div>
                        <div className="text-xs text-[#C4B5FD] font-mono-num">
                          {msgCount} messages · {memCount} memories
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-col gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenMemories(cid)}
                        className="w-full min-h-[44px] px-4 rounded-xl border border-[#A855F7]/35 bg-[#18052B] hover:bg-[#23083D] text-xs font-semibold text-white inline-flex items-center justify-center gap-2 transition-colors"
                      >
                        <Brain className="w-4 h-4 text-[#C084FC]" />
                        <span>View &amp; Edit {c.name}’s Memories</span>
                      </button>

                      <div className="grid grid-cols-2 gap-2">
                        {confirmClearChat !== cid ? (
                          <button
                            type="button"
                            disabled={msgCount === 0}
                            onClick={() => setConfirmClearChat(cid)}
                            className="min-h-[44px] px-3 rounded-xl border border-rose-500/35 bg-[#140414] hover:border-rose-400 text-xs font-medium text-rose-200 inline-flex items-center justify-center gap-1.5 disabled:opacity-40 transition-colors"
                          >
                            <MessageSquareOff className="w-3.5 h-3.5" />
                            <span>Clear Chat</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={async () => {
                              await onClearChat(cid);
                              setConfirmClearChat(null);
                              onNotify(`Cleared ${c.name}'s chat history`);
                            }}
                            className="min-h-[44px] px-3 rounded-xl bg-rose-600 text-xs font-semibold text-white"
                          >
                            Confirm Clear Chat
                          </button>
                        )}

                        {confirmClearMem !== cid ? (
                          <button
                            type="button"
                            disabled={memCount === 0}
                            onClick={() => setConfirmClearMem(cid)}
                            className="min-h-[44px] px-3 rounded-xl border border-rose-500/35 bg-[#140414] hover:border-rose-400 text-xs font-medium text-rose-200 inline-flex items-center justify-center gap-1.5 disabled:opacity-40 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Clear Memories</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={async () => {
                              await onClearMemories(cid);
                              setConfirmClearMem(null);
                              onNotify(`Cleared ${c.name}'s memories`);
                            }}
                            className="min-h-[44px] px-3 rounded-xl bg-rose-600 text-xs font-semibold text-white"
                          >
                            Confirm Clear
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Firebase Cloud Sync */}
          <section className="neon-card rounded-3xl p-5 sm:p-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <div className="h-11 w-11 rounded-2xl bg-[#18052B] border border-[#A855F7]/40 flex items-center justify-center shrink-0">
                  {user ? (
                    <Cloud className="w-5 h-5 text-[#C084FC]" />
                  ) : (
                    <CloudOff className="w-5 h-5 text-[#9A8AB8]" />
                  )}
                </div>
                <div>
                  <h2 className="font-display text-lg font-semibold text-white">
                    Cloud Memory Sync (Firestore)
                  </h2>
                  {user ? (
                    <p className="mt-0.5 text-sm text-[#C4B5FD]">
                      Signed in as <span className="text-white font-medium">{user.email}</span> ·
                      Conversations and memories sync automatically across devices.
                    </p>
                  ) : (
                    <p className="mt-0.5 text-sm text-[#A998C9]">
                      Currently saving locally on this device. Sign in with Google to back up and sync both friends’ conversations and memories in Firebase Firestore.
                    </p>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                {user ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void onManualSync()}
                      disabled={isSyncing}
                      className="min-h-[44px] px-4 rounded-xl border border-[#A855F7]/35 bg-[#18052B] hover:bg-[#23083D] text-xs font-medium text-white inline-flex items-center gap-2 transition-colors disabled:opacity-60 whitespace-nowrap"
                    >
                      <RefreshCw className={`w-4 h-4 text-[#C084FC] ${isSyncing ? 'animate-spin' : ''}`} />
                      <span>{isSyncing ? 'Syncing...' : 'Sync Now'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void onSignOut()}
                      className="min-h-[44px] px-4 rounded-xl border border-[#A855F7]/25 bg-[#050505] hover:border-rose-500/40 text-xs font-medium text-[#C4B5FD] hover:text-rose-200 inline-flex items-center gap-2 transition-colors whitespace-nowrap"
                    >
                      <LogOut className="w-4 h-4" />
                      <span>Sign Out</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => void onSignIn()}
                    className="min-h-[44px] px-4 rounded-xl neon-button text-xs font-semibold text-white inline-flex items-center gap-2 whitespace-nowrap"
                  >
                    <LogIn className="w-4 h-4" />
                    <span>Sign in with Google</span>
                  </button>
                )}
              </div>
            </div>
          </section>

          {/* App Install & Backup */}
          <section className="neon-card rounded-3xl p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-lg font-semibold text-white">
                App Install &amp; Full Backup
              </h2>
              <p className="mt-1 text-sm text-[#A998C9]">
                Install RIRA on your device or export all chats, memories, and settings as JSON.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <PWAInstallButton />
              <button
                type="button"
                onClick={handleExportBackup}
                className="min-h-[44px] px-4 rounded-xl border border-[#A855F7]/35 bg-[#18052B] hover:bg-[#23083D] text-xs font-medium text-white inline-flex items-center gap-2 transition-colors whitespace-nowrap"
              >
                <Download className="w-4 h-4 text-[#C084FC]" />
                <span>Export JSON</span>
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
