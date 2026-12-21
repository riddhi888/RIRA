export type CharacterId = 'male' | 'female';

export type PreferredLanguage = 'auto' | 'english' | 'bengali' | 'banglish' | 'hindi';

export type VoiceLanguage = 'en-US' | 'bn-BD' | 'bn-IN' | 'hi-IN';

export type MemoryCategory =
  | 'Personal'
  | 'Interests'
  | 'Favorites'
  | 'Preferences'
  | 'Events'
  | 'Emotional'
  | 'Conversations'
  | 'Inside Jokes'
  | 'Goals'
  | 'Moments';

export type NavTab = 'home' | 'chats' | 'voice' | 'memories' | 'settings';

export type RomanceIntensity = 'off' | 'subtle' | 'playful' | 'romantic';

export const ROMANCE_INTENSITY_OPTIONS: Array<{
  value: RomanceIntensity;
  label: string;
  description: string;
}> = [
  { value: 'off', label: 'Off', description: 'Strictly platonic best friends' },
  { value: 'subtle', label: 'Subtle', description: 'Warm compliments & soft hints' },
  { value: 'playful', label: 'Playful', description: 'Cute teasing, shy moments & flirting' },
  { value: 'romantic', label: 'Romantic', description: 'Sweet nicknames, affection & playful jealousy' },
];

export interface CharacterProfile {
  id: CharacterId;
  name: string;
  gender: 'male' | 'female';
  statusText: string;
  personality: string;
  tone: string;
  bio: string;
  preferredLanguage: PreferredLanguage;
  romanceIntensity?: RomanceIntensity;
  photoDataUrl: string | null;
  updatedAt: number;
}

export interface ChatMessage {
  id: string;
  characterId: CharacterId;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  status?: 'sending' | 'sent' | 'failed';
  errorMessage?: string;
}

export interface MemoryItem {
  id: string;
  characterId: CharacterId;
  content: string;
  category: MemoryCategory;
  pinned: boolean;
  source: 'auto' | 'manual';
  createdAt: number;
  updatedAt: number;
}

export interface UserSettings {
  userName: string;
  preferredLanguage: PreferredLanguage;
  voiceLanguage: VoiceLanguage;
}

export type GeminiVoiceName = 'Puck' | 'Charon' | 'Fenrir' | 'Kore' | 'Zephyr';

export type VoiceEngine = 'auto' | 'browser';

export const GEMINI_VOICE_OPTIONS: Array<{
  value: GeminiVoiceName;
  label: string;
  genderHint: 'male' | 'female';
  tone: string;
}> = [
  { value: 'Puck', label: 'Puck — Warm & Playful', genderHint: 'male', tone: 'Warm natural voice' },
  { value: 'Charon', label: 'Charon — Calm & Deep', genderHint: 'male', tone: 'Grounded calm voice' },
  { value: 'Fenrir', label: 'Fenrir — Energetic & Bold', genderHint: 'male', tone: 'Lively bold voice' },
  { value: 'Kore', label: 'Kore — Soft & Expressive', genderHint: 'female', tone: 'Soft expressive voice' },
  { value: 'Zephyr', label: 'Zephyr — Bright & Friendly', genderHint: 'female', tone: 'Bright friendly voice' },
];

export interface VoicePreferences {
  autoSpeakInChat: boolean;
  autoSpeakInVoiceMode: boolean;
  handsFreeTurnTaking: boolean;
  speechRate: number;
  voiceEngine: VoiceEngine;
  bargeInEnabled: boolean;
  geminiVoiceByChar: Record<CharacterId, GeminiVoiceName>;
  voiceUriByChar: Record<CharacterId, string | null>;
}

export type ThemeSurfacePreset = 'midnight-neon' | 'obsidian' | 'void' | 'velvet';
export type ThemeAccentPreset = 'neon-purple' | 'violet-pink' | 'electric-violet' | 'royal-orchid' | 'amethyst';
export type ThemeGlowLevel = 'subtle' | 'balanced' | 'vivid';

export interface DarkThemePreferences {
  surface: ThemeSurfacePreset;
  accent: ThemeAccentPreset;
  glow: ThemeGlowLevel;
  ambientAura: boolean;
}

export const THEME_SURFACE_OPTIONS: Array<{
  value: ThemeSurfacePreset;
  label: string;
  bgHex: string;
  deepHex: string;
}> = [
  { value: 'midnight-neon', label: 'Midnight Aurora', bgHex: '#060516', deepHex: '#180B36' },
  { value: 'obsidian', label: 'Pure Black', bgHex: '#050505', deepHex: '#18052B' },
  { value: 'void', label: 'Midnight Void', bgHex: '#030310', deepHex: '#12082E' },
  { value: 'velvet', label: 'Dark Plum', bgHex: '#0A0416', deepHex: '#23093E' },
];

export const THEME_ACCENT_OPTIONS: Array<{
  value: ThemeAccentPreset;
  label: string;
  accentHex: string;
  brightHex: string;
  rgb: string;
}> = [
  { value: 'neon-purple', label: 'Violet Pink', accentHex: '#A855F7', brightHex: '#F472B6', rgb: '168, 85, 247' },
  { value: 'violet-pink', label: 'Neon Pink', accentHex: '#EC4899', brightHex: '#F472B6', rgb: '236, 72, 153' },
  { value: 'electric-violet', label: 'Electric Indigo', accentHex: '#8B5CF6', brightHex: '#C084FC', rgb: '139, 92, 246' },
  { value: 'royal-orchid', label: 'Royal Orchid', accentHex: '#C084FC', brightHex: '#F5D0FE', rgb: '192, 132, 252' },
  { value: 'amethyst', label: 'Deep Amethyst', accentHex: '#9333EA', brightHex: '#E879F9', rgb: '147, 51, 234' },
];

export type NotificationFrequency = 'hourly' | 'low' | 'balanced' | 'frequent';

export interface CharacterScheduleConfig {
  enabled: boolean;
  intervalMinutes: number;
  fixedIntervalMode: boolean;
  morningEnabled: boolean;
  afternoonEnabled: boolean;
  eveningEnabled: boolean;
  nightEnabled: boolean;
  spontaneousEnabled: boolean;
  minIntervalMinutes: number;
  maxIntervalMinutes: number;
  nextScheduledAt: number | null;
  lastSentAt: number | null;
}

export interface ScheduleSettings {
  autoMessagesEnabled: boolean;
  notificationsPaused?: boolean;
  quietHoursEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  timezone: string;
  notificationFrequency: NotificationFrequency;
  characters: Record<CharacterId, CharacterScheduleConfig>;
}

export const INTERVAL_PRESETS: Array<{ value: number; label: string }> = [
  { value: 30, label: '30m' },
  { value: 45, label: '45m' },
  { value: 60, label: '1h' },
  { value: 90, label: '1.5h' },
  { value: 120, label: '2h' },
  { value: 180, label: '3h' },
  { value: 240, label: '4h' },
];

export const FREQUENCY_OPTIONS: {
  value: NotificationFrequency;
  label: string;
  description: string;
}[] = [
  {
    value: 'hourly',
    label: 'Every Hour (Exact Interval)',
    description: 'Uses each friend’s exact check-in interval (default 60 min)',
  },
  {
    value: 'balanced',
    label: 'Balanced (3–4 / day)',
    description: 'Morning, afternoon, evening, or night check-ins',
  },
  {
    value: 'frequent',
    label: 'Active (6–8 / day)',
    description: 'Frequent spontaneous texts throughout active hours',
  },
  {
    value: 'low',
    label: 'Gentle (1–2 / day)',
    description: 'Occasional calm check-ins with longer gaps',
  },
];

// Validation limits synchronized with firebase-blueprint.json
export const FIELD_LIMITS = {
  USER_NAME_MAX: 60,
  CHARACTER_NAME_MAX: 40,
  STATUS_TEXT_MAX: 60,
  PERSONALITY_MAX: 400,
  TONE_MAX: 120,
  BIO_MAX: 500,
  MESSAGE_CONTENT_MAX: 8000,
  MEMORY_CONTENT_MAX: 600,
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
} as const;

export const STYLE_FIELD_LIMITS = {
  SPEAKER_LABEL_MAX: 60,
  FILE_NAME_MAX: 120,
  SPEAKING_PATTERNS_MAX: 400,
  VOCABULARY_MAX: 400,
  BENGALI_BANGLISH_MAX: 400,
  HUMOR_TEASING_MAX: 350,
  CARING_EXPRESSIONS_MAX: 350,
  EMOTIONAL_COMM_MAX: 350,
  LENGTH_REPLY_MAX: 350,
  EMOJI_HABITS_MAX: 200,
  NICKNAMES_TERMS_MAX: 250,
  STYLE_SUMMARY_MAX: 500,
} as const;

export interface WhatsAppStyleProfile {
  characterId: CharacterId;
  enabled: boolean;
  speakerLabel: string;
  fileName: string;
  messageCountAnalyzed: number;
  avgWordsPerMessage: number;
  speakingPatterns: string;
  vocabulary: string;
  bengaliBanglishStyle: string;
  humorAndTeasing: string;
  caringExpressions: string;
  emotionalCommunication: string;
  messageLengthAndReplyPatterns: string;
  emojiHabits: string;
  nicknamesAndTerms?: string;
  styleSummary: string;
  importedAt: number;
  updatedAt: number;
}

export const MEMORY_CATEGORIES: MemoryCategory[] = [
  'Personal',
  'Interests',
  'Favorites',
  'Preferences',
  'Events',
  'Emotional',
  'Conversations',
  'Inside Jokes',
  'Goals',
  'Moments',
];

export const LANGUAGE_OPTIONS: { value: PreferredLanguage; label: string; hint: string }[] = [
  { value: 'auto', label: 'Auto Multilingual', hint: 'Matches Bengali, Banglish, Hindi & English' },
  { value: 'banglish', label: 'Banglish', hint: 'Bengali in English script' },
  { value: 'bengali', label: 'Bengali (বাংলা)', hint: 'Natural Bengali script' },
  { value: 'hindi', label: 'Hindi / Hinglish', hint: 'Natural Hindi & Hinglish' },
  { value: 'english', label: 'English', hint: 'Conversational English' },
];

export const VOICE_LANGUAGE_OPTIONS: { value: VoiceLanguage; label: string }[] = [
  { value: 'en-US', label: 'English / Banglish (en-US)' },
  { value: 'bn-BD', label: 'Bengali - Bangladesh (bn-BD)' },
  { value: 'bn-IN', label: 'Bengali - India (bn-IN)' },
  { value: 'hi-IN', label: 'Hindi (hi-IN)' },
];
