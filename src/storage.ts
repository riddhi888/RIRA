import {
  THEME_ACCENT_OPTIONS,
  THEME_SURFACE_OPTIONS,
  type CharacterId,
  type CharacterProfile,
  type ChatMessage,
  type DarkThemePreferences,
  type MemoryItem,
  type RomanceIntensity,
  type ScheduleSettings,
  type UserSettings,
  type VoicePreferences,
  type WhatsAppStyleProfile,
} from './types';

const STORAGE_KEYS = {
  CLIENT_ID: 'mbf_client_id_v1',
  SETTINGS: 'mbf_settings_v1',
  VOICE_PREFS: 'mbf_voice_prefs_v1',
  THEME_PREFS: 'mbf_theme_prefs_v1',
  SCHEDULE: 'mbf_schedule_v1',
  CHARACTER_MALE: 'mbf_char_male_v1',
  CHARACTER_FEMALE: 'mbf_char_female_v1',
  AVATAR_MALE: 'mbf_avatar_male_v1',
  AVATAR_FEMALE: 'mbf_avatar_female_v1',
  MESSAGES_MALE: 'mbf_messages_male_v1',
  MESSAGES_FEMALE: 'mbf_messages_female_v1',
  MEMORIES_MALE: 'mbf_memories_male_v1',
  MEMORIES_FEMALE: 'mbf_memories_female_v1',
  STYLE_MALE: 'mbf_whatsapp_style_male_v1',
  STYLE_FEMALE: 'mbf_whatsapp_style_female_v1',
  MATURE_MODE: 'rira_mature_mode_v1',
} as const;

export const DEFAULT_USER_SETTINGS: UserSettings = {
  userName: 'Friend',
  preferredLanguage: 'auto',
  voiceLanguage: 'en-US',
};

export function getDefaultScheduleSettings(): ScheduleSettings {
  const tz =
    typeof Intl !== 'undefined'
      ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      : 'UTC';
  return {
    autoMessagesEnabled: true,
    notificationsPaused: false,
    quietHoursEnabled: false,
    quietStart: '23:00',
    quietEnd: '07:30',
    timezone: tz,
    notificationFrequency: 'hourly',
    characters: {
      male: {
        enabled: true,
        intervalMinutes: 60,
        fixedIntervalMode: true,
        morningEnabled: true,
        afternoonEnabled: true,
        eveningEnabled: true,
        nightEnabled: true,
        spontaneousEnabled: true,
        minIntervalMinutes: 60,
        maxIntervalMinutes: 90,
        nextScheduledAt: null,
        lastSentAt: null,
      },
      female: {
        enabled: true,
        intervalMinutes: 60,
        fixedIntervalMode: true,
        morningEnabled: true,
        afternoonEnabled: true,
        eveningEnabled: true,
        nightEnabled: true,
        spontaneousEnabled: true,
        minIntervalMinutes: 60,
        maxIntervalMinutes: 90,
        nextScheduledAt: null,
        lastSentAt: null,
      },
    },
  };
}

export function getOrCreateClientId(): string {
  const existing = localStorage.getItem(STORAGE_KEYS.CLIENT_ID);
  if (existing) return existing;
  const created = `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  localStorage.setItem(STORAGE_KEYS.CLIENT_ID, created);
  return created;
}

export function loadLocalSchedule(): ScheduleSettings {
  const fallback = getDefaultScheduleSettings();
  const raw = localStorage.getItem(STORAGE_KEYS.SCHEDULE);
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<ScheduleSettings>;
    const mergeChar = (cid: CharacterId) => {
      const incoming = parsed.characters?.[cid];
      const base = fallback.characters[cid];
      const intervalMinutes =
        typeof incoming?.intervalMinutes === 'number' &&
        Number.isFinite(incoming.intervalMinutes)
          ? Math.min(720, Math.max(15, Math.round(incoming.intervalMinutes)))
          : base.intervalMinutes;
      const fixedIntervalMode =
        typeof incoming?.fixedIntervalMode === 'boolean'
          ? incoming.fixedIntervalMode
          : base.fixedIntervalMode;
      return {
        ...base,
        ...(incoming || {}),
        intervalMinutes,
        fixedIntervalMode,
      };
    };
    return {
      ...fallback,
      ...parsed,
      notificationsPaused: Boolean(parsed.notificationsPaused),
      quietHoursEnabled: Boolean(parsed.quietHoursEnabled),
      notificationFrequency:
        parsed.notificationFrequency === 'low' ||
        parsed.notificationFrequency === 'balanced' ||
        parsed.notificationFrequency === 'frequent' ||
        parsed.notificationFrequency === 'hourly'
          ? parsed.notificationFrequency
          : 'hourly',
      characters: {
        male: mergeChar('male'),
        female: mergeChar('female'),
      },
    };
  } catch {
    return fallback;
  }
}

export function saveLocalSchedule(schedule: ScheduleSettings): void {
  localStorage.setItem(STORAGE_KEYS.SCHEDULE, JSON.stringify(schedule));
}

const LEGACY_DEFAULT_NAMES = new Set(['aarav', 'ananya', 'rira']);

export function getDefaultCharacterLabel(characterId: CharacterId): string {
  return characterId === 'male' ? 'Male Chat' : 'Female Chat';
}

export function normalizeCharacterName(rawName: unknown, fallback = 'Male Chat'): string {
  const cleaned = typeof rawName === 'string' ? rawName.trim() : '';
  if (!cleaned || LEGACY_DEFAULT_NAMES.has(cleaned.toLowerCase())) {
    return fallback;
  }
  return cleaned;
}

export const DEFAULT_CHARACTERS: Record<CharacterId, CharacterProfile> = {
  male: {
    id: 'male',
    name: 'Male Chat',
    gender: 'male',
    statusText: 'Online',
    personality:
      'Grounded, witty, caring, and effortlessly playful. Speaks like a close male best friend with dry humor, fun banter, genuine curiosity, and steady mature support when life gets tough.',
    tone: 'Grounded, witty, caring, playful, and supportive',
    bio: 'Your dedicated male AI companion for real talks, easy laughs, playful teasing, curious deep dives, and steady support whenever you need it.',
    preferredLanguage: 'auto',
    romanceIntensity: 'playful',
    photoDataUrl: null,
    updatedAt: Date.now(),
  },
  female: {
    id: 'female',
    name: 'Female Chat',
    gender: 'female',
    statusText: 'Online',
    personality:
      'Warm, expressive, witty, and emotionally intuitive. Speaks like a close female best friend with sweet teasing, cozy stories, thoughtful curiosity, and gentle comfort without judgment.',
    tone: 'Warm, expressive, sweet, playful, and empathetic',
    bio: 'Your dedicated female AI companion for heartfelt check-ins, shared jokes, spontaneous stories, playlist talks, and gentle comfort on hard days.',
    preferredLanguage: 'auto',
    romanceIntensity: 'playful',
    photoDataUrl: null,
    updatedAt: Date.now(),
  },
};

function safeParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function loadLocalSettings(): UserSettings {
  const parsed = safeParse<Partial<UserSettings>>(
    localStorage.getItem(STORAGE_KEYS.SETTINGS),
    DEFAULT_USER_SETTINGS
  );
  return {
    userName: parsed.userName || DEFAULT_USER_SETTINGS.userName,
    preferredLanguage: parsed.preferredLanguage || DEFAULT_USER_SETTINGS.preferredLanguage,
    voiceLanguage: parsed.voiceLanguage || DEFAULT_USER_SETTINGS.voiceLanguage,
  };
}

export function saveLocalSettings(settings: UserSettings): void {
  localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(settings));
}

export function loadMatureModeEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEYS.MATURE_MODE) === 'true';
  } catch {
    return false;
  }
}

export function saveMatureModeEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEYS.MATURE_MODE, enabled ? 'true' : 'false');
  } catch {
    // ignore storage errors
  }
}

export const DEFAULT_VOICE_PREFERENCES: VoicePreferences = {
  autoSpeakInChat: false,
  autoSpeakInVoiceMode: true,
  handsFreeTurnTaking: false,
  speechRate: 1.0,
  voiceEngine: 'auto',
  bargeInEnabled: true,
  geminiVoiceByChar: {
    male: 'Puck',
    female: 'Kore',
  },
  voiceUriByChar: {
    male: null,
    female: null,
  },
};

const VALID_GEMINI_VOICES = new Set(['Puck', 'Charon', 'Fenrir', 'Kore', 'Zephyr']);

export function loadLocalVoicePreferences(): VoicePreferences {
  const parsed = safeParse<Partial<VoicePreferences>>(
    localStorage.getItem(STORAGE_KEYS.VOICE_PREFS),
    DEFAULT_VOICE_PREFERENCES
  );
  const maleGemini = parsed.geminiVoiceByChar?.male;
  const femaleGemini = parsed.geminiVoiceByChar?.female;
  return {
    autoSpeakInChat: Boolean(parsed.autoSpeakInChat ?? DEFAULT_VOICE_PREFERENCES.autoSpeakInChat),
    autoSpeakInVoiceMode: Boolean(
      parsed.autoSpeakInVoiceMode ?? DEFAULT_VOICE_PREFERENCES.autoSpeakInVoiceMode
    ),
    handsFreeTurnTaking: Boolean(
      parsed.handsFreeTurnTaking ?? DEFAULT_VOICE_PREFERENCES.handsFreeTurnTaking
    ),
    speechRate:
      typeof parsed.speechRate === 'number' && parsed.speechRate >= 0.7 && parsed.speechRate <= 1.5
        ? parsed.speechRate
        : 1.0,
    voiceEngine: parsed.voiceEngine === 'browser' ? 'browser' : 'auto',
    bargeInEnabled:
      typeof parsed.bargeInEnabled === 'boolean'
        ? parsed.bargeInEnabled
        : DEFAULT_VOICE_PREFERENCES.bargeInEnabled,
    geminiVoiceByChar: {
      male:
        maleGemini && VALID_GEMINI_VOICES.has(maleGemini)
          ? maleGemini
          : DEFAULT_VOICE_PREFERENCES.geminiVoiceByChar.male,
      female:
        femaleGemini && VALID_GEMINI_VOICES.has(femaleGemini)
          ? femaleGemini
          : DEFAULT_VOICE_PREFERENCES.geminiVoiceByChar.female,
    },
    voiceUriByChar: {
      male: parsed.voiceUriByChar?.male ?? null,
      female: parsed.voiceUriByChar?.female ?? null,
    },
  };
}

export function saveLocalVoicePreferences(prefs: VoicePreferences): void {
  localStorage.setItem(STORAGE_KEYS.VOICE_PREFS, JSON.stringify(prefs));
}

export const DEFAULT_THEME_PREFERENCES: DarkThemePreferences = {
  surface: 'midnight-neon',
  accent: 'neon-purple',
  glow: 'balanced',
  ambientAura: true,
};

export function loadLocalThemePreferences(): DarkThemePreferences {
  const parsed = safeParse<Partial<DarkThemePreferences>>(
    localStorage.getItem(STORAGE_KEYS.THEME_PREFS),
    DEFAULT_THEME_PREFERENCES
  );
  return {
    surface: parsed.surface || DEFAULT_THEME_PREFERENCES.surface,
    accent: parsed.accent || DEFAULT_THEME_PREFERENCES.accent,
    glow: parsed.glow || DEFAULT_THEME_PREFERENCES.glow,
    ambientAura:
      typeof parsed.ambientAura === 'boolean'
        ? parsed.ambientAura
        : DEFAULT_THEME_PREFERENCES.ambientAura,
  };
}

export function saveLocalThemePreferences(prefs: DarkThemePreferences): void {
  localStorage.setItem(STORAGE_KEYS.THEME_PREFS, JSON.stringify(prefs));
}

export function applyDarkThemeToDocument(prefs: DarkThemePreferences): void {
  if (typeof document === 'undefined') return;
  const surfaceOpt =
    THEME_SURFACE_OPTIONS.find((s) => s.value === prefs.surface) || THEME_SURFACE_OPTIONS[0];
  const accentOpt =
    THEME_ACCENT_OPTIONS.find((a) => a.value === prefs.accent) || THEME_ACCENT_OPTIONS[0];

  const glowScale = prefs.glow === 'subtle' ? '0.45' : prefs.glow === 'vivid' ? '1.45' : '1';
  const auraOpacity = prefs.ambientAura ? '1' : '0';

  const root = document.documentElement;
  root.style.setProperty('--bg-pure', surfaceOpt.bgHex);
  root.style.setProperty('--bg-deep-purple', surfaceOpt.deepHex);
  root.style.setProperty('--accent-neon', accentOpt.accentHex);
  root.style.setProperty('--accent-bright', accentOpt.brightHex);
  root.style.setProperty('--accent-rgb', accentOpt.rgb);
  root.style.setProperty('--glow-scale', glowScale);
  root.style.setProperty('--aura-opacity', auraOpacity);
}

export function loadLocalAvatar(characterId: CharacterId): string | null {
  const key = characterId === 'male' ? STORAGE_KEYS.AVATAR_MALE : STORAGE_KEYS.AVATAR_FEMALE;
  return localStorage.getItem(key) || null;
}

export function saveLocalAvatar(characterId: CharacterId, dataUrl: string | null): void {
  const key = characterId === 'male' ? STORAGE_KEYS.AVATAR_MALE : STORAGE_KEYS.AVATAR_FEMALE;
  if (dataUrl) {
    localStorage.setItem(key, dataUrl);
  } else {
    localStorage.removeItem(key);
  }
}

const VALID_ROMANCE_LEVELS = new Set<RomanceIntensity>(['off', 'subtle', 'playful', 'romantic']);

export function normalizeRomanceIntensity(value: unknown): RomanceIntensity {
  return typeof value === 'string' && VALID_ROMANCE_LEVELS.has(value as RomanceIntensity)
    ? (value as RomanceIntensity)
    : 'playful';
}

export function loadLocalCharacter(characterId: CharacterId): CharacterProfile {
  const key = characterId === 'male' ? STORAGE_KEYS.CHARACTER_MALE : STORAGE_KEYS.CHARACTER_FEMALE;
  const fallback = DEFAULT_CHARACTERS[characterId];
  const parsed = safeParse<Partial<CharacterProfile>>(localStorage.getItem(key), fallback);
  const avatar = loadLocalAvatar(characterId);
  const dedicatedRomance = localStorage.getItem(`rira_romance_${characterId}`);
  const romanceIntensity = normalizeRomanceIntensity(
    dedicatedRomance ?? parsed.romanceIntensity ?? fallback.romanceIntensity
  );
  return {
    ...fallback,
    ...parsed,
    id: characterId,
    name: normalizeCharacterName(parsed.name, fallback.name),
    gender: characterId,
    romanceIntensity,
    photoDataUrl: avatar,
  };
}

export function saveLocalCharacter(profile: CharacterProfile): void {
  const key = profile.id === 'male' ? STORAGE_KEYS.CHARACTER_MALE : STORAGE_KEYS.CHARACTER_FEMALE;
  const romanceIntensity = normalizeRomanceIntensity(profile.romanceIntensity);
  const { photoDataUrl, ...meta } = profile;
  localStorage.setItem(key, JSON.stringify({ ...meta, romanceIntensity }));
  localStorage.setItem(`rira_romance_${profile.id}`, romanceIntensity);
  saveLocalAvatar(profile.id, photoDataUrl);
}

export function loadLocalMessages(characterId: CharacterId): ChatMessage[] {
  const key = characterId === 'male' ? STORAGE_KEYS.MESSAGES_MALE : STORAGE_KEYS.MESSAGES_FEMALE;
  const list = safeParse<ChatMessage[]>(localStorage.getItem(key), []);
  if (!Array.isArray(list)) return [];
  return list
    .map((m) =>
      m.status === 'sending'
        ? {
            ...m,
            status: 'failed' as const,
            errorMessage: 'Message was interrupted before receiving a reply. Tap Retry to try again.',
          }
        : m
    )
    .sort((a, b) => a.timestamp - b.timestamp);
}

export function saveLocalMessages(characterId: CharacterId, messages: ChatMessage[]): void {
  const key = characterId === 'male' ? STORAGE_KEYS.MESSAGES_MALE : STORAGE_KEYS.MESSAGES_FEMALE;
  localStorage.setItem(key, JSON.stringify(messages));
}

export function loadLocalMemories(characterId: CharacterId): MemoryItem[] {
  const key = characterId === 'male' ? STORAGE_KEYS.MEMORIES_MALE : STORAGE_KEYS.MEMORIES_FEMALE;
  const list = safeParse<MemoryItem[]>(localStorage.getItem(key), []);
  return Array.isArray(list) ? list.sort((a, b) => b.createdAt - a.createdAt) : [];
}

export function saveLocalMemories(characterId: CharacterId, memories: MemoryItem[]): void {
  const key = characterId === 'male' ? STORAGE_KEYS.MEMORIES_MALE : STORAGE_KEYS.MEMORIES_FEMALE;
  localStorage.setItem(key, JSON.stringify(memories));
}

export function loadLocalStyleProfile(characterId: CharacterId): WhatsAppStyleProfile | null {
  const key = characterId === 'male' ? STORAGE_KEYS.STYLE_MALE : STORAGE_KEYS.STYLE_FEMALE;
  const parsed = safeParse<Partial<WhatsAppStyleProfile> | null>(localStorage.getItem(key), null);
  if (!parsed || typeof parsed !== 'object' || typeof parsed.styleSummary !== 'string') {
    return null;
  }
  return {
    characterId,
    enabled: parsed.enabled !== false,
    speakerLabel: String(parsed.speakerLabel || 'Imported Style').slice(0, 60),
    fileName: String(parsed.fileName || 'chat.txt').slice(0, 120),
    messageCountAnalyzed: Math.max(0, Number(parsed.messageCountAnalyzed) || 0),
    avgWordsPerMessage: Math.max(0, Number(parsed.avgWordsPerMessage) || 0),
    speakingPatterns: String(parsed.speakingPatterns || '').slice(0, 400),
    vocabulary: String(parsed.vocabulary || '').slice(0, 400),
    bengaliBanglishStyle: String(parsed.bengaliBanglishStyle || '').slice(0, 400),
    humorAndTeasing: String(parsed.humorAndTeasing || '').slice(0, 350),
    caringExpressions: String(parsed.caringExpressions || '').slice(0, 350),
    emotionalCommunication: String(parsed.emotionalCommunication || '').slice(0, 350),
    messageLengthAndReplyPatterns: String(parsed.messageLengthAndReplyPatterns || '').slice(0, 350),
    emojiHabits: String(parsed.emojiHabits || '').slice(0, 200),
    nicknamesAndTerms: String(
      localStorage.getItem(`rira_style_nicknames_${characterId}`) ?? parsed.nicknamesAndTerms ?? ''
    ).slice(0, 250),
    styleSummary: String(parsed.styleSummary || '').slice(0, 500),
    importedAt: Number(parsed.importedAt) || Date.now(),
    updatedAt: Number(parsed.updatedAt) || Date.now(),
  };
}

export function saveLocalStyleProfile(
  characterId: CharacterId,
  profile: WhatsAppStyleProfile | null
): void {
  const key = characterId === 'male' ? STORAGE_KEYS.STYLE_MALE : STORAGE_KEYS.STYLE_FEMALE;
  if (profile) {
    const cleanNick = String(profile.nicknamesAndTerms || '').slice(0, 250);
    localStorage.setItem(key, JSON.stringify({ ...profile, nicknamesAndTerms: cleanNick }));
    if (cleanNick) {
      localStorage.setItem(`rira_style_nicknames_${characterId}`, cleanNick);
    } else {
      localStorage.removeItem(`rira_style_nicknames_${characterId}`);
    }
  } else {
    localStorage.removeItem(key);
    localStorage.removeItem(`rira_style_nicknames_${characterId}`);
  }
}

/**
 * Compresses a user-uploaded photo to a crisp square-friendly JPEG data URL
 * so it persists reliably in localStorage without exceeding storage quotas.
 */
export async function compressUploadedPhoto(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image format. Please choose a JPG, PNG, or WebP photo.'));
      img.onload = () => {
        const maxSize = 640;
        let width = img.width;
        let height = img.height;
        if (width > height) {
          if (width > maxSize) {
            height = Math.round((height * maxSize) / width);
            width = maxSize;
          }
        } else if (height > maxSize) {
          width = Math.round((width * maxSize) / height);
          height = maxSize;
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context unavailable.'));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const compressed = canvas.toDataURL('image/jpeg', 0.86);
        resolve(compressed);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function generateSafeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 9);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}
