import React, { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Brain,
  Cloud,
  Home,
  MessageCircle,
  PhoneCall,
  Settings as SettingsIcon,
} from 'lucide-react';
import {
  addChatMessageToCloud,
  auth,
  clearCharacterMemoriesInCloud,
  clearCharacterMessagesInCloud,
  deleteChatMessageFromCloud,
  deleteMemoryFromCloud,
  deleteStyleProfileFromCloud,
  fetchCharacterProfilesFromCloud,
  fetchChatMessagesFromCloud,
  fetchMemoriesFromCloud,
  fetchStyleProfileFromCloud,
  fetchUserSettingsFromCloud,
  saveCharacterProfileToCloud,
  saveMemoryToCloud,
  saveStyleProfileToCloud,
  signInWithGoogle,
  signOutUser,
  syncUserSettingsToCloud,
} from './firebase';
import {
  applyDarkThemeToDocument,
  generateSafeId,
  getOrCreateClientId,
  loadLocalCharacter,
  loadLocalMemories,
  loadLocalMessages,
  loadLocalSchedule,
  loadLocalSettings,
  loadLocalStyleProfile,
  loadLocalThemePreferences,
  loadLocalVoicePreferences,
  loadMatureModeEnabled,
  normalizeCharacterName,
  saveMatureModeEnabled,
  saveLocalCharacter,
  saveLocalMemories,
  saveLocalMessages,
  saveLocalSchedule,
  saveLocalSettings,
  saveLocalStyleProfile,
  saveLocalThemePreferences,
  saveLocalVoicePreferences,
} from './storage';
import type {
  CharacterId,
  CharacterProfile,
  ChatMessage,
  DarkThemePreferences,
  MemoryCategory,
  MemoryItem,
  NavTab,
  ScheduleSettings,
  UserSettings,
  VoiceLanguage,
  VoicePreferences,
  WhatsAppStyleProfile,
} from './types';
import { useVoicePlayback } from './voice';
import { HomeView } from './components/HomeView';
import { ChatView } from './components/ChatView';
import { VoiceCallView } from './components/VoiceCallView';
import { MemoriesView } from './components/MemoriesView';
import { SettingsView } from './components/SettingsView';
import { ProfileSettingsModal } from './components/ProfileSettingsModal';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { PWAUpdateBanner } from './components/PWAUpdateBanner';
import { usePWAUpdate } from './hooks/usePWAUpdate';
import { syncExistingPushSubscription } from './push';

export default function App() {
  const pwaUpdate = usePWAUpdate();
  const [clientId] = useState<string>(() => getOrCreateClientId());
  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [activeCharacterId, setActiveCharacterId] = useState<CharacterId>('male');
  const [profileModalCharId, setProfileModalCharId] = useState<CharacterId | null>(null);

  const [settings, setSettings] = useState<UserSettings>(() => loadLocalSettings());
  const [voicePrefs, setVoicePrefs] = useState<VoicePreferences>(() =>
    loadLocalVoicePreferences()
  );
  const [themePrefs, setThemePrefs] = useState<DarkThemePreferences>(() => {
    const initial = loadLocalThemePreferences();
    applyDarkThemeToDocument(initial);
    return initial;
  });
  const [schedule, setSchedule] = useState<ScheduleSettings>(() => loadLocalSchedule());
  const [matureModeEnabled, setMatureModeEnabled] = useState<boolean>(() =>
    loadMatureModeEnabled()
  );
  const matureModeRef = useRef<boolean>(matureModeEnabled);
  matureModeRef.current = matureModeEnabled;
  const playback = useVoicePlayback();
  const [characters, setCharacters] = useState<Record<CharacterId, CharacterProfile>>(() => ({
    male: loadLocalCharacter('male'),
    female: loadLocalCharacter('female'),
  }));
  const [messagesByChar, setMessagesByChar] = useState<Record<CharacterId, ChatMessage[]>>(() => ({
    male: loadLocalMessages('male'),
    female: loadLocalMessages('female'),
  }));
  const [memoriesByChar, setMemoriesByChar] = useState<Record<CharacterId, MemoryItem[]>>(() => ({
    male: loadLocalMemories('male'),
    female: loadLocalMemories('female'),
  }));
  const [styleProfilesByChar, setStyleProfilesByChar] = useState<
    Record<CharacterId, WhatsAppStyleProfile | null>
  >(() => ({
    male: loadLocalStyleProfile('male'),
    female: loadLocalStyleProfile('female'),
  }));
  const [settingsInitialSection, setSettingsInitialSection] = useState<'all' | 'whatsapp'>('all');
  const [unreadByChar, setUnreadByChar] = useState<Record<CharacterId, number>>({
    male: 0,
    female: 0,
  });

  const [typingByChar, setTypingByChar] = useState<Record<CharacterId, boolean>>({
    male: false,
    female: false,
  });
  const [chatErrorByChar, setChatErrorByChar] = useState<Record<CharacterId, string | null>>({
    male: null,
    female: null,
  });

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [messageBanner, setMessageBanner] = useState<{
    characterId: CharacterId;
    senderName: string;
    preview: string;
    timestamp: number;
  } | null>(null);

  const activeViewRef = useRef({ activeTab, activeCharacterId });
  activeViewRef.current = { activeTab, activeCharacterId };

  const userRef = useRef({ user, authReady });
  userRef.current = { user, authReady };

  const charactersRef = useRef(characters);
  charactersRef.current = characters;

  const messagesByCharRef = useRef(messagesByChar);
  messagesByCharRef.current = messagesByChar;

  const memoriesByCharRef = useRef(memoriesByChar);
  memoriesByCharRef.current = memoriesByChar;

  const styleProfilesRef = useRef(styleProfilesByChar);
  styleProfilesRef.current = styleProfilesByChar;

  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    applyDarkThemeToDocument(themePrefs);
  }, [themePrefs]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (!messageBanner) return;
    const t = setTimeout(() => setMessageBanner(null), 5800);
    return () => clearTimeout(t);
  }, [messageBanner]);

  const hydrateFromCloud = useCallback(async (uid: string) => {
    setIsSyncing(true);
    try {
      // 1. User settings
      const cloudSettings = await fetchUserSettingsFromCloud(uid);
      if (cloudSettings) {
        setSettings(cloudSettings);
        saveLocalSettings(cloudSettings);
      } else {
        const local = loadLocalSettings();
        await syncUserSettingsToCloud(uid, local);
      }

      // 2. Character profiles (keep local uploaded photoDataUrl intact)
      const cloudChars = await fetchCharacterProfilesFromCloud(uid);
      const nextChars: Record<CharacterId, CharacterProfile> = {
        male: loadLocalCharacter('male'),
        female: loadLocalCharacter('female'),
      };

      for (const cid of ['male', 'female'] as CharacterId[]) {
        const cloudChar = cloudChars[cid];
        if (cloudChar) {
          nextChars[cid] = {
            ...nextChars[cid],
            ...cloudChar,
            name: normalizeCharacterName(cloudChar.name, cid === 'male' ? 'Male Chat' : 'Female Chat'),
            romanceIntensity: nextChars[cid].romanceIntensity ?? 'playful',
            photoDataUrl: nextChars[cid].photoDataUrl,
          };
          saveLocalCharacter(nextChars[cid]);
        } else {
          await saveCharacterProfileToCloud(uid, nextChars[cid]);
        }
      }
      setCharacters(nextChars);

      // 3. Separate conversations, memories & imported style profiles per character
      const [maleMsgs, femaleMsgs, maleMems, femaleMems, maleStyle, femaleStyle] = await Promise.all([
        fetchChatMessagesFromCloud(uid, 'male'),
        fetchChatMessagesFromCloud(uid, 'female'),
        fetchMemoriesFromCloud(uid, 'male'),
        fetchMemoriesFromCloud(uid, 'female'),
        fetchStyleProfileFromCloud(uid, 'male').catch(() => null),
        fetchStyleProfileFromCloud(uid, 'female').catch(() => null),
      ]);

      // Merge local & cloud messages per character without losing unsynced offline entries
      const mergeMsgs = (cloudList: ChatMessage[], localList: ChatMessage[]) => {
        const map = new Map<string, ChatMessage>();
        for (const m of localList) map.set(m.id, m);
        for (const m of cloudList) map.set(m.id, m);
        return Array.from(map.values()).sort((a, b) => a.timestamp - b.timestamp);
      };

      const localMaleMsgs = loadLocalMessages('male');
      const localFemaleMsgs = loadLocalMessages('female');
      const maleCloudIds = new Set(maleMsgs.map((m) => m.id));
      const femaleCloudIds = new Set(femaleMsgs.map((m) => m.id));

      for (const m of localMaleMsgs
        .filter((x) => !maleCloudIds.has(x.id) && x.status !== 'failed')
        .slice(-30)) {
        await addChatMessageToCloud(uid, m);
      }
      for (const m of localFemaleMsgs
        .filter((x) => !femaleCloudIds.has(x.id) && x.status !== 'failed')
        .slice(-30)) {
        await addChatMessageToCloud(uid, m);
      }

      const finalMaleMsgs = mergeMsgs(maleMsgs, localMaleMsgs);
      const finalFemaleMsgs = mergeMsgs(femaleMsgs, localFemaleMsgs);
      saveLocalMessages('male', finalMaleMsgs);
      saveLocalMessages('female', finalFemaleMsgs);
      setMessagesByChar({ male: finalMaleMsgs, female: finalFemaleMsgs });

      const mergeMemories = (cloudList: MemoryItem[], localList: MemoryItem[]) => {
        const map = new Map<string, MemoryItem>();
        for (const mem of localList) map.set(mem.id, mem);
        for (const mem of cloudList) map.set(mem.id, mem);
        return Array.from(map.values()).sort((a, b) => b.createdAt - a.createdAt);
      };

      const localMaleMems = loadLocalMemories('male');
      const localFemaleMems = loadLocalMemories('female');
      const maleMemCloudIds = new Set(maleMems.map((m) => m.id));
      const femaleMemCloudIds = new Set(femaleMems.map((m) => m.id));

      for (const mem of localMaleMems.filter((x) => !maleMemCloudIds.has(x.id)).slice(0, 40)) {
        await saveMemoryToCloud(uid, mem);
      }
      for (const mem of localFemaleMems.filter((x) => !femaleMemCloudIds.has(x.id)).slice(0, 40)) {
        await saveMemoryToCloud(uid, mem);
      }

      const finalMaleMems = mergeMemories(maleMems, localMaleMems);
      const finalFemaleMems = mergeMemories(femaleMems, localFemaleMems);
      saveLocalMemories('male', finalMaleMems);
      saveLocalMemories('female', finalFemaleMems);
      setMemoriesByChar({ male: finalMaleMems, female: finalFemaleMems });

      const localMaleStyle = loadLocalStyleProfile('male');
      const localFemaleStyle = loadLocalStyleProfile('female');
      const resolveStyle = async (
        cid: CharacterId,
        cloudVal: WhatsAppStyleProfile | null,
        localVal: WhatsAppStyleProfile | null
      ) => {
        if (cloudVal && (!localVal || cloudVal.updatedAt >= localVal.updatedAt)) {
          saveLocalStyleProfile(cid, cloudVal);
          return cloudVal;
        }
        if (localVal) {
          await saveStyleProfileToCloud(uid, localVal).catch(() => undefined);
          return localVal;
        }
        return null;
      };
      const [finalMaleStyle, finalFemaleStyle] = await Promise.all([
        resolveStyle('male', maleStyle, localMaleStyle),
        resolveStyle('female', femaleStyle, localFemaleStyle),
      ]);
      setStyleProfilesByChar({ male: finalMaleStyle, female: finalFemaleStyle });
    } catch (error) {
      console.error('Cloud sync error:', error);
      showToast('Cloud sync paused — local changes preserved');
    } finally {
      setIsSyncing(false);
    }
  }, [showToast]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
      if (currentUser && currentUser.emailVerified) {
        void hydrateFromCloud(currentUser.uid);
      }
    });
    return unsub;
  }, [hydrateFromCloud]);

  const openCharacterChat = useCallback((charId: CharacterId) => {
    setActiveCharacterId(charId);
    setActiveTab('chats');
    setUnreadByChar((prev) => ({ ...prev, [charId]: 0 }));
  }, []);

  useEffect(() => {
    if (activeTab === 'chats' && unreadByChar[activeCharacterId] > 0) {
      setUnreadByChar((prev) => ({ ...prev, [activeCharacterId]: 0 }));
    }
  }, [activeTab, activeCharacterId, unreadByChar]);

  const syncScheduleToServer = useCallback(
    async (scheduleOverride?: ScheduleSettings) => {
      const targetSchedule = scheduleOverride || schedule;
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 10_000);
      try {
        const res = await fetch('/api/schedule/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            clientId,
            userName: settings.userName,
            preferredLanguage: settings.preferredLanguage,
            schedule: targetSchedule,
            characters: {
              male: {
                id: characters.male.id,
                name: characters.male.name,
                gender: characters.male.gender,
                personality: characters.male.personality,
                tone: characters.male.tone,
                bio: characters.male.bio,
                preferredLanguage: characters.male.preferredLanguage,
                romanceIntensity: characters.male.romanceIntensity ?? 'playful',
              },
              female: {
                id: characters.female.id,
                name: characters.female.name,
                gender: characters.female.gender,
                personality: characters.female.personality,
                tone: characters.female.tone,
                bio: characters.female.bio,
                preferredLanguage: characters.female.preferredLanguage,
                romanceIntensity: characters.female.romanceIntensity ?? 'playful',
              },
            },
            histories: {
              male: (messagesByChar.male || []).slice(-14).map((m) => ({
                role: m.role,
                content: m.content,
                timestamp: m.timestamp,
              })),
              female: (messagesByChar.female || []).slice(-14).map((m) => ({
                role: m.role,
                content: m.content,
                timestamp: m.timestamp,
              })),
            },
            memories: {
              male: [...(memoriesByChar.male || [])]
                .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt)
                .slice(0, 40)
                .map((m) => ({
                  content: m.content,
                  category: m.category,
                  pinned: Boolean(m.pinned),
                })),
              female: [...(memoriesByChar.female || [])]
                .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt)
                .slice(0, 40)
                .map((m) => ({
                  content: m.content,
                  category: m.category,
                  pinned: Boolean(m.pinned),
                })),
            },
            styleProfiles: {
              male: styleProfilesByChar.male ?? null,
              female: styleProfilesByChar.female ?? null,
            },
          }),
        });

        if (!res.ok) return;
        const data = (await res.json()) as { schedule?: ScheduleSettings };
        if (data.schedule) {
          const srv = data.schedule;
          setSchedule((prev) => {
            const unchanged =
              prev.characters.male.nextScheduledAt === srv.characters.male.nextScheduledAt &&
              prev.characters.female.nextScheduledAt === srv.characters.female.nextScheduledAt &&
              prev.characters.male.lastSentAt === srv.characters.male.lastSentAt &&
              prev.characters.female.lastSentAt === srv.characters.female.lastSentAt;
            if (unchanged) return prev;
            saveLocalSchedule(srv);
            return srv;
          });
        }
      } catch {
        // Offline, timed out, or server unavailable; local schedule preserved
      } finally {
        window.clearTimeout(timer);
      }
    },
    [clientId, settings, schedule, characters, messagesByChar, memoriesByChar, styleProfilesByChar]
  );

  const pollInFlightRef = useRef(false);

  const pollScheduledMessages = useCallback(async () => {
    if (pollInFlightRef.current) return;
    pollInFlightRef.current = true;
    const syncController = new AbortController();
    const syncTimer = window.setTimeout(() => syncController.abort(), 10_000);
    try {
      const res = await fetch(`/api/schedule/sync?clientId=${encodeURIComponent(clientId)}`, {
        cache: 'no-store',
        signal: syncController.signal,
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        schedule?: ScheduleSettings | null;
        pendingMessages?: Partial<
          Record<
            CharacterId,
            Array<{ id: string; characterId: CharacterId; content: string; timestamp: number }>
          >
        >;
      };

      const pending = data.pendingMessages;
      const ackIds: Partial<Record<CharacterId, string[]>> = {};
      const newlyDelivered: Array<{ charId: CharacterId; content: string; timestamp: number }> = [];

      if (pending) {
        const { user: curUser, authReady: curAuthReady } = userRef.current;
        for (const cid of ['male', 'female'] as CharacterId[]) {
          const incoming = pending[cid] || [];
          if (incoming.length === 0) continue;
          ackIds[cid] = incoming.map((m) => m.id);

          const currentList = messagesByCharRef.current[cid] || [];
          const seenIds = new Set(currentList.map((m) => m.id));
          const additions: ChatMessage[] = [];
          for (const item of incoming) {
            if (seenIds.has(item.id)) continue;
            seenIds.add(item.id);
            const chatMsg: ChatMessage = {
              id: item.id,
              characterId: cid,
              role: 'assistant',
              content: item.content,
              timestamp: item.timestamp,
            };
            additions.push(chatMsg);
            newlyDelivered.push({ charId: cid, content: item.content, timestamp: item.timestamp });
            if (curAuthReady && curUser?.emailVerified) {
              void addChatMessageToCloud(curUser.uid, chatMsg).catch(() => undefined);
            }
          }

          if (additions.length > 0) {
            setMessagesByChar((prev) => {
              const existing = prev[cid] || [];
              const existingIds = new Set(existing.map((m) => m.id));
              const fresh = additions.filter((m) => !existingIds.has(m.id));
              if (fresh.length === 0) return prev;
              const merged = [...existing, ...fresh].sort((a, b) => a.timestamp - b.timestamp);
              saveLocalMessages(cid, merged);
              return { ...prev, [cid]: merged };
            });
          }
        }
      }

      if (newlyDelivered.length > 0) {
        const view = activeViewRef.current;
        const countByChar: Record<CharacterId, number> = { male: 0, female: 0 };
        for (const item of newlyDelivered) {
          const isViewingThatChat =
            view.activeTab === 'chats' && view.activeCharacterId === item.charId;
          if (!isViewingThatChat) {
            countByChar[item.charId] += 1;
          }
        }
        if (countByChar.male > 0 || countByChar.female > 0) {
          setUnreadByChar((prev) => ({
            male: prev.male + countByChar.male,
            female: prev.female + countByChar.female,
          }));
          if (!schedule.notificationsPaused && !data.schedule?.notificationsPaused) {
            const latest = newlyDelivered[newlyDelivered.length - 1];
            const fallbackLabel = latest.charId === 'male' ? 'Male Chat' : 'Female Chat';
            const senderName = normalizeCharacterName(characters[latest.charId].name, fallbackLabel);
            setMessageBanner({
              characterId: latest.charId,
              senderName,
              preview: latest.content,
              timestamp: latest.timestamp,
            });
          }
        }
      }

      if ((ackIds.male && ackIds.male.length > 0) || (ackIds.female && ackIds.female.length > 0)) {
        const ackController = new AbortController();
        const ackTimer = window.setTimeout(() => ackController.abort(), 10_000);
        try {
          await fetch('/api/schedule/ack', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: ackController.signal,
            body: JSON.stringify({ clientId, idsByChar: ackIds }),
          });
        } finally {
          window.clearTimeout(ackTimer);
        }
      }

      if (data.schedule) {
        const srv = data.schedule;
        setSchedule((prev) => {
          const unchanged =
            prev.notificationsPaused === srv.notificationsPaused &&
            prev.quietHoursEnabled === srv.quietHoursEnabled &&
            prev.characters.male.nextScheduledAt === srv.characters.male.nextScheduledAt &&
            prev.characters.female.nextScheduledAt === srv.characters.female.nextScheduledAt &&
            prev.characters.male.lastSentAt === srv.characters.male.lastSentAt &&
            prev.characters.female.lastSentAt === srv.characters.female.lastSentAt;
          if (unchanged) return prev;
          saveLocalSchedule(srv);
          return srv;
        });
      }
    } catch {
      // Ignore transient network errors or timeouts during background poll
    } finally {
      window.clearTimeout(syncTimer);
      pollInFlightRef.current = false;
    }
  }, [clientId, characters, schedule.notificationsPaused]);

  // Debounced schedule & context registration on server
  useEffect(() => {
    const timer = setTimeout(() => {
      void syncScheduleToServer();
    }, 600);
    return () => clearTimeout(timer);
  }, [syncScheduleToServer]);

  // Silently keep any already-granted push subscription synced with the server & SW cache
  useEffect(() => {
    const timer = setTimeout(() => {
      void syncExistingPushSubscription(clientId);
    }, 1500);
    return () => clearTimeout(timer);
  }, [clientId]);

  // Poll for server-initiated autonomous messages every 20s and on window focus
  useEffect(() => {
    void pollScheduledMessages();
    const interval = setInterval(() => {
      void pollScheduledMessages();
    }, 20_000);

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        void pollScheduledMessages();
      }
    };
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [pollScheduledMessages]);

  // Deep link from notification URL (?chat=male|female) & service worker postMessage
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const chatParam = params.get('chat');
    if (chatParam === 'male' || chatParam === 'female') {
      openCharacterChat(chatParam);
      window.history.replaceState({}, '', window.location.pathname);
    }

    if (!('serviceWorker' in navigator)) return;
    const onSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; characterId?: string } | undefined;
      if (
        data?.type === 'OPEN_CHARACTER_CHAT' &&
        (data.characterId === 'male' || data.characterId === 'female')
      ) {
        openCharacterChat(data.characterId);
        void pollScheduledMessages();
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onSwMessage);
  }, [openCharacterChat, pollScheduledMessages]);

  const handleUpdateSchedule = async (next: ScheduleSettings) => {
    setSchedule(next);
    saveLocalSchedule(next);
    await syncScheduleToServer(next);
  };

  const handleTriggerProactive = async (
    characterId: CharacterId,
    ignoreQuietHours = false
  ): Promise<{ delivered?: boolean; skippedReason?: string }> => {
    await syncScheduleToServer();
    const res = await fetch('/api/schedule/trigger', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId, characterId, ignoreQuietHours }),
    });
    const data = (await res.json()) as {
      delivered?: { id: string; characterId: CharacterId; content: string; timestamp: number };
      skippedReason?: string;
      schedule?: ScheduleSettings;
      pushSent?: number;
      error?: string;
    };

    if (!res.ok) {
      throw new Error(data.error || 'Failed to trigger autonomous message.');
    }

    if (data.skippedReason) {
      showToast(data.skippedReason);
      return { skippedReason: data.skippedReason };
    }

    if (data.schedule) {
      setSchedule(data.schedule);
      saveLocalSchedule(data.schedule);
    }

    if (data.delivered) {
      const chatMsg: ChatMessage = {
        id: data.delivered.id,
        characterId,
        role: 'assistant',
        content: data.delivered.content,
        timestamp: data.delivered.timestamp,
      };
      setMessagesByChar((prev) => {
        const existing = prev[characterId] || [];
        if (existing.some((m) => m.id === chatMsg.id)) return prev;
        const nextList = [...existing, chatMsg].sort((a, b) => a.timestamp - b.timestamp);
        saveLocalMessages(characterId, nextList);
        return { ...prev, [characterId]: nextList };
      });
      if (authReady && user?.emailVerified) {
        void addChatMessageToCloud(user.uid, chatMsg).catch(() => undefined);
      }
      await fetch('/api/schedule/ack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, idsByChar: { [characterId]: [data.delivered.id] } }),
      });

      const view = activeViewRef.current;
      if (!(view.activeTab === 'chats' && view.activeCharacterId === characterId)) {
        setUnreadByChar((prev) => ({ ...prev, [characterId]: prev[characterId] + 1 }));
      }

      showToast(
        `${characters[characterId].name} sent a message${data.pushSent ? ' (+ Web Push)' : ''}`
      );
      return { delivered: true };
    }

    return {};
  };

  const handleUpdateSettings = async (next: UserSettings) => {
    setSettings(next);
    saveLocalSettings(next);
    if (authReady && user?.emailVerified) {
      await syncUserSettingsToCloud(user.uid, next);
    }
  };

  const handleUpdateCharacter = async (updated: CharacterProfile) => {
    setCharacters((prev) => ({
      ...prev,
      [updated.id]: updated,
    }));
    saveLocalCharacter(updated);
    if (authReady && user?.emailVerified) {
      await saveCharacterProfileToCloud(user.uid, updated);
    }
  };

  const isDuplicateMemoryText = (candidate: string, existingTexts: string[]): boolean => {
    const normalize = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const normCand = normalize(candidate);
    if (!normCand) return true;
    const candTokens = new Set(normCand.split(' ').filter((w) => w.length > 2));
    for (const prev of existingTexts) {
      const normPrev = normalize(prev);
      if (!normPrev) continue;
      if (normCand === normPrev) return true;
      const prevTokens = new Set(normPrev.split(' ').filter((w) => w.length > 2));
      if (candTokens.size >= 4 && prevTokens.size >= 4) {
        let overlap = 0;
        for (const t of candTokens) {
          if (prevTokens.has(t)) overlap += 1;
        }
        const union = candTokens.size + prevTokens.size - overlap;
        if (union > 0 && overlap / union >= 0.72) {
          return true;
        }
      }
    }
    return false;
  };

  const handleAddMemoriesBatch = async (
    characterId: CharacterId,
    items: Array<{ content: string; category: MemoryCategory }>,
    source: 'auto' | 'manual' = 'manual'
  ) => {
    if (items.length === 0) return;
    const now = Date.now();
    const existing = memoriesByCharRef.current[characterId] || [];
    const seenTexts = existing.map((m) => m.content);
    const additions: MemoryItem[] = [];

    items.forEach((raw, index) => {
      const clean = raw.content.trim();
      if (!clean || isDuplicateMemoryText(clean, seenTexts)) return;
      seenTexts.push(clean);
      additions.push({
        id: generateSafeId(`mem${index}`),
        characterId,
        content: clean,
        category: raw.category,
        pinned: source === 'manual',
        source,
        createdAt: now + index,
        updatedAt: now + index,
      });
    });

    if (additions.length === 0) return;

    const nextList = [...additions, ...existing];
    memoriesByCharRef.current = { ...memoriesByCharRef.current, [characterId]: nextList };
    saveLocalMemories(characterId, nextList);
    setMemoriesByChar((prev) => ({
      ...prev,
      [characterId]: [
        ...additions,
        ...(prev[characterId] || []).filter(
          (m) => !additions.some((a) => a.id === m.id)
        ),
      ],
    }));

    const { user: curUser, authReady: curAuthReady } = userRef.current;
    if (curAuthReady && curUser?.emailVerified) {
      for (const mem of additions) {
        await saveMemoryToCloud(curUser.uid, mem).catch((e) => console.error(e));
      }
    }
  };

  const handleAddMemory = async (
    characterId: CharacterId,
    content: string,
    category: MemoryCategory,
    source: 'auto' | 'manual' = 'manual'
  ) => {
    await handleAddMemoriesBatch(characterId, [{ content, category }], source);
  };

  const handleUpdateMemory = async (updated: MemoryItem) => {
    const current = memoriesByChar[updated.characterId] || [];
    const nextList = current.map((m) => (m.id === updated.id ? updated : m));
    setMemoriesByChar((prev) => ({ ...prev, [updated.characterId]: nextList }));
    saveLocalMemories(updated.characterId, nextList);

    if (authReady && user?.emailVerified) {
      await saveMemoryToCloud(user.uid, updated);
    }
  };

  const handleDeleteMemory = async (characterId: CharacterId, memoryId: string) => {
    const current = memoriesByChar[characterId] || [];
    const nextList = current.filter((m) => m.id !== memoryId);
    setMemoriesByChar((prev) => ({ ...prev, [characterId]: nextList }));
    saveLocalMemories(characterId, nextList);

    if (authReady && user?.emailVerified) {
      await deleteMemoryFromCloud(user.uid, characterId, memoryId);
    }
    showToast('Memory removed');
  };

  const handleClearChat = async (characterId: CharacterId) => {
    setMessagesByChar((prev) => ({ ...prev, [characterId]: [] }));
    setUnreadByChar((prev) => ({ ...prev, [characterId]: 0 }));
    setChatErrorByChar((prev) => ({ ...prev, [characterId]: null }));
    if (playback.activeCharacterId === characterId) {
      playback.stop();
    }
    saveLocalMessages(characterId, []);
    if (authReady && user?.emailVerified) {
      await clearCharacterMessagesInCloud(user.uid, characterId);
    }
  };

  const handleClearMemories = async (characterId: CharacterId) => {
    setMemoriesByChar((prev) => ({ ...prev, [characterId]: [] }));
    saveLocalMemories(characterId, []);
    if (authReady && user?.emailVerified) {
      await clearCharacterMemoriesInCloud(user.uid, characterId);
    }
  };

  const handleSaveStyleProfile = async (profile: WhatsAppStyleProfile) => {
    const updated: WhatsAppStyleProfile = { ...profile, updatedAt: Date.now() };
    styleProfilesRef.current = { ...styleProfilesRef.current, [updated.characterId]: updated };
    setStyleProfilesByChar((prev) => ({ ...prev, [updated.characterId]: updated }));
    saveLocalStyleProfile(updated.characterId, updated);
    const { user: curUser, authReady: curAuthReady } = userRef.current;
    if (curAuthReady && curUser?.emailVerified) {
      await saveStyleProfileToCloud(curUser.uid, updated).catch(() => {
        console.warn('Style profile saved locally; deploy updated firestore.rules for cloud sync.');
      });
    }
  };

  const handleToggleStyleProfile = async (characterId: CharacterId, enabled: boolean) => {
    const current = styleProfilesRef.current[characterId];
    if (!current) return;
    const updated: WhatsAppStyleProfile = { ...current, enabled, updatedAt: Date.now() };
    await handleSaveStyleProfile(updated);
    showToast(
      enabled
        ? `${characters[characterId].name}'s imported style enabled`
        : `${characters[characterId].name}'s imported style paused`
    );
  };

  const handleDeleteStyleProfile = async (characterId: CharacterId) => {
    styleProfilesRef.current = { ...styleProfilesRef.current, [characterId]: null };
    setStyleProfilesByChar((prev) => ({ ...prev, [characterId]: null }));
    saveLocalStyleProfile(characterId, null);
    const { user: curUser, authReady: curAuthReady } = userRef.current;
    if (curAuthReady && curUser?.emailVerified) {
      await deleteStyleProfileFromCloud(curUser.uid, characterId).catch(() => undefined);
    }
  };

  const handleDeleteMessage = async (characterId: CharacterId, messageId: string) => {
    const current = messagesByChar[characterId] || [];
    const nextList = current.filter((m) => m.id !== messageId);
    setMessagesByChar((prev) => ({ ...prev, [characterId]: nextList }));
    saveLocalMessages(characterId, nextList);
    if (authReady && user?.emailVerified) {
      await deleteChatMessageFromCloud(user.uid, characterId, messageId);
    }
  };

  const handleUpdateVoicePrefs = useCallback((next: VoicePreferences) => {
    setVoicePrefs(next);
    saveLocalVoicePreferences(next);
  }, []);

  const handleUpdateThemePrefs = useCallback((next: DarkThemePreferences) => {
    setThemePrefs(next);
    saveLocalThemePreferences(next);
    applyDarkThemeToDocument(next);
  }, []);

  const openVoiceMode = useCallback((charId: CharacterId) => {
    setActiveCharacterId(charId);
    setActiveTab('voice');
    setUnreadByChar((prev) => ({ ...prev, [charId]: 0 }));
  }, []);

  const requestCompanionReply = async (
    targetId: CharacterId,
    userMsg: ChatMessage,
    historyBeforeMessage: ChatMessage[],
    options?: { voiceCallMode?: boolean }
  ): Promise<ChatMessage | null> => {
    const targetChar = charactersRef.current[targetId];
    const currentSettings = settingsRef.current;
    const charMemories = (memoriesByCharRef.current[targetId] || []).slice().sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.createdAt - a.createdAt;
    });

    setTypingByChar((prev) => ({ ...prev, [targetId]: true }));
    setChatErrorByChar((prev) => ({ ...prev, [targetId]: null }));

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 65_000);

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          character: {
            id: targetChar.id,
            name: targetChar.name,
            gender: targetChar.gender,
            personality: targetChar.personality,
            tone: targetChar.tone,
            bio: targetChar.bio,
            preferredLanguage: targetChar.preferredLanguage,
            romanceIntensity: targetChar.romanceIntensity ?? 'playful',
          },
          history: historyBeforeMessage
            .filter((m) => m.status !== 'failed' && m.content.trim().length > 0)
            .slice(-20)
            .map((m) => ({
              role: m.role,
              content: m.content,
              timestamp: m.timestamp,
            })),
          message: userMsg.content,
          memories: [...charMemories]
            .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt)
            .slice(0, 120)
            .map((m) => ({
              content: m.content,
              category: m.category,
              pinned: Boolean(m.pinned),
            })),
          userName: currentSettings.userName,
          preferredLanguage: currentSettings.preferredLanguage,
          styleProfile: styleProfilesRef.current[targetId]?.enabled
            ? styleProfilesRef.current[targetId]
            : null,
          matureModeEnabled: Boolean(matureModeRef.current),
          voiceCallMode: Boolean(options?.voiceCallMode),
        }),
      });

      const rawBody = await response.text();
      let data: {
        reply?: string;
        memoriesToSave?: Array<{ content: string; category: MemoryCategory }>;
        error?: string;
      } = {};
      if (rawBody) {
        try {
          data = JSON.parse(rawBody) as typeof data;
        } catch {
          data = {};
        }
      }

      if (!response.ok) {
        throw new Error(
          data.error ||
            (response.status === 504
              ? 'The AI took too long to reply. Tap Retry to try again.'
              : 'Could not reach the AI companion server right now. Tap Retry to try again.')
        );
      }

      const cleanReply = typeof data.reply === 'string' ? data.reply.trim() : '';
      if (!cleanReply) {
        throw new Error('The AI returned an empty reply. Tap Retry to try again.');
      }

      const aiMsg: ChatMessage = {
        id: generateSafeId('msg'),
        characterId: targetId,
        role: 'assistant',
        content: cleanReply,
        timestamp: Date.now(),
        status: 'sent',
      };

      setMessagesByChar((prev) => {
        const currentList = prev[targetId] || [];
        const updatedList = currentList.map((m) =>
          m.id === userMsg.id ? { ...m, status: 'sent' as const, errorMessage: undefined } : m
        );
        const latest = [...updatedList, aiMsg];
        saveLocalMessages(targetId, latest);
        return { ...prev, [targetId]: latest };
      });

      const { user: curUser, authReady: curAuthReady } = userRef.current;
      if (curAuthReady && curUser?.emailVerified) {
        void addChatMessageToCloud(curUser.uid, { ...userMsg, status: 'sent' }).catch((e) =>
          console.error(e)
        );
        void addChatMessageToCloud(curUser.uid, aiMsg).catch((e) => console.error(e));
      }

      if (Array.isArray(data.memoriesToSave) && data.memoriesToSave.length > 0) {
        await handleAddMemoriesBatch(
          targetId,
          data.memoriesToSave.map((m) => ({
            content: String(m.content || '').trim(),
            category: (m.category || 'Personal') as MemoryCategory,
          })),
          'auto'
        );
      }

      return aiMsg;
    } catch (error) {
      let friendlyMsg = 'Could not send your message right now. Tap Retry to try again.';
      if (error instanceof DOMException && error.name === 'AbortError') {
        friendlyMsg = 'The response timed out. Check your connection and tap Retry.';
      } else if (error instanceof TypeError && error.message.toLowerCase().includes('fetch')) {
        friendlyMsg = 'Network connection lost. Reconnect and tap Retry.';
      } else if (error instanceof Error && error.message.trim()) {
        friendlyMsg = error.message.trim();
      }

      setMessagesByChar((prev) => {
        const currentList = prev[targetId] || [];
        const updatedList = currentList.map((m) =>
          m.id === userMsg.id
            ? { ...m, status: 'failed' as const, errorMessage: friendlyMsg }
            : m
        );
        saveLocalMessages(targetId, updatedList);
        return { ...prev, [targetId]: updatedList };
      });
      setChatErrorByChar((prev) => ({ ...prev, [targetId]: friendlyMsg }));
      return null;
    } finally {
      window.clearTimeout(timeoutId);
      setTypingByChar((prev) => ({ ...prev, [targetId]: false }));
    }
  };

  const handleSendMessage = async (
    text: string,
    options?: { voiceCallMode?: boolean }
  ): Promise<ChatMessage | null> => {
    const cleanText = text.trim();
    if (!cleanText) return null;

    const targetId = activeCharacterId;
    if (typingByChar[targetId]) return null;

    const priorMessages = messagesByCharRef.current[targetId] || [];
    const userMsg: ChatMessage = {
      id: generateSafeId('msg'),
      characterId: targetId,
      role: 'user',
      content: cleanText,
      timestamp: Date.now(),
      status: 'sending',
    };

    setMessagesByChar((prev) => {
      const nextList = [...(prev[targetId] || []), userMsg];
      saveLocalMessages(targetId, nextList);
      return { ...prev, [targetId]: nextList };
    });

    return requestCompanionReply(targetId, userMsg, priorMessages, options);
  };

  const handleRetryMessage = async (
    characterId: CharacterId,
    messageId: string
  ): Promise<ChatMessage | null> => {
    if (typingByChar[characterId]) return null;

    const currentList = messagesByCharRef.current[characterId] || [];
    const msgIndex = currentList.findIndex((m) => m.id === messageId && m.role === 'user');
    if (msgIndex === -1) return null;

    const failedMsg = currentList[msgIndex];
    const historyBefore = currentList.slice(0, msgIndex);
    const retryingMsg: ChatMessage = {
      ...failedMsg,
      status: 'sending',
      errorMessage: undefined,
    };

    setMessagesByChar((prev) => {
      const nextList = (prev[characterId] || []).map((m) =>
        m.id === messageId ? retryingMsg : m
      );
      saveLocalMessages(characterId, nextList);
      return { ...prev, [characterId]: nextList };
    });

    return requestCompanionReply(characterId, retryingMsg, historyBefore);
  };

  const handleSignIn = async () => {
    try {
      const signedInUser = await signInWithGoogle();
      showToast(`Signed in as ${signedInUser.displayName || signedInUser.email}`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Google sign-in cancelled');
    }
  };

  const handleSignOut = async () => {
    await signOutUser();
    showToast('Signed out — local mode active');
  };

  const handleRecordVoiceTurn = useCallback(
    (charId: CharacterId, role: 'user' | 'assistant', content: string) => {
      const clean = content.trim();
      if (!clean) return;
      const newMsg: ChatMessage = {
        id: generateSafeId(role === 'user' ? 'vmsg_u' : 'vmsg_a'),
        characterId: charId,
        role,
        content: clean,
        timestamp: Date.now(),
        status: 'sent',
      };
      setMessagesByChar((prev) => {
        const current = prev[charId] || [];
        const last = current[current.length - 1];
        if (last && last.role === role && last.content === clean) {
          return prev;
        }
        const updated = [...current, newMsg];
        saveLocalMessages(charId, updated);
        return { ...prev, [charId]: updated };
      });
      if (user) {
        void addChatMessageToCloud(user.uid, newMsg).catch(() => undefined);
      }
    },
    [user]
  );

  const navItems: { id: NavTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'chats', label: 'Chats', icon: MessageCircle },
    { id: 'voice', label: 'Call', icon: PhoneCall },
    { id: 'memories', label: 'Memories', icon: Brain },
    { id: 'settings', label: 'Settings', icon: SettingsIcon },
  ];

  return (
    <div className="h-[100dvh] w-full flex flex-col ambient-purple-glow text-[#F5F3FF] overflow-hidden">
      <OfflineIndicator />

      {/* Top Subtle Utility Bar (only on non-chat/voice views to keep mobile sticky height <= 15%) */}
      {activeTab !== 'chats' && activeTab !== 'voice' && (
        <header className="shrink-0 border-b border-[#818CF8]/20 glass-bar px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => setActiveTab('home')}
            className="inline-flex items-center gap-2.5 font-display text-sm sm:text-base font-bold tracking-wide text-white whitespace-nowrap shrink-0"
          >
            <img
              src="/src/assets/images/rira_app_logo_1797698893753.jpg"
              alt="RIRA logo"
              referrerPolicy="no-referrer"
              className="w-8 h-8 rounded-xl object-cover border border-[#F472B6]/45 shadow-[0_0_16px_-2px_rgba(236,72,153,0.45)] shrink-0"
            />
            <span className="rira-gradient-text">RIRA</span>
          </button>

          <div className="flex items-center gap-2.5 shrink-0">
            <PWAInstallButton compact />
            <button
              type="button"
              onClick={() => {
                if (user) {
                  setActiveTab('settings');
                } else {
                  void handleSignIn();
                }
              }}
              className="min-h-[40px] px-3 rounded-xl border border-[#818CF8]/35 bg-[#120F33]/85 hover:border-[#F472B6]/60 text-xs font-medium text-[#F5F3FF] inline-flex items-center gap-1.5 transition-all active:scale-95 whitespace-nowrap"
            >
              <Cloud className={`w-3.5 h-3.5 ${user ? 'text-[#4ADE80]' : 'text-[#F472B6]'}`} />
              <span>{user ? (isSyncing ? 'Syncing...' : 'Synced') : 'Cloud Sync'}</span>
            </button>
          </div>
        </header>
      )}

      {/* Main Content Viewport */}
      <main className="flex-1 min-h-0 flex flex-col overflow-y-auto">
        {activeTab === 'home' && (
          <HomeView
            characters={characters}
            messagesByChar={messagesByChar}
            memoriesByChar={memoriesByChar}
            unreadByChar={unreadByChar}
            schedule={schedule}
            onOpenChat={openCharacterChat}
            onOpenVoiceMode={openVoiceMode}
            onOpenProfileSettings={(charId) => setProfileModalCharId(charId)}
            onUpdateCharacter={handleUpdateCharacter}
            onNotify={showToast}
          />
        )}

        {activeTab === 'chats' && (
          <ChatView
            activeCharacterId={activeCharacterId}
            characters={characters}
            messages={messagesByChar[activeCharacterId] || []}
            memoriesCount={(memoriesByChar[activeCharacterId] || []).length}
            settings={settings}
            voicePrefs={voicePrefs}
            playback={playback}
            isTyping={typingByChar[activeCharacterId]}
            chatError={chatErrorByChar[activeCharacterId]}
            onSelectCharacter={(id) => openCharacterChat(id)}
            onBackHome={() => setActiveTab('home')}
            onOpenVoiceMode={(id) => openVoiceMode(id)}
            onOpenMemories={(id) => {
              setActiveCharacterId(id);
              setActiveTab('memories');
            }}
            onOpenProfileSettings={(id) => setProfileModalCharId(id)}
            onSendMessage={handleSendMessage}
            onRetryMessage={(msgId) => handleRetryMessage(activeCharacterId, msgId)}
            onDismissError={() =>
              setChatErrorByChar((prev) => ({ ...prev, [activeCharacterId]: null }))
            }
            onDeleteMessage={(msgId) => handleDeleteMessage(activeCharacterId, msgId)}
            onPinMemoryFromMessage={async (msg) => {
              await handleAddMemory(activeCharacterId, msg.content, 'Moments', 'manual');
              showToast(`Pinned to ${characters[activeCharacterId].name}'s memories`);
            }}
            onVoiceLanguageChange={(voiceLanguage: VoiceLanguage) =>
              void handleUpdateSettings({ ...settings, voiceLanguage })
            }
            onUpdateVoicePrefs={handleUpdateVoicePrefs}
            onNotify={showToast}
          />
        )}

        {activeTab === 'voice' && (
          <VoiceCallView
            activeCharacterId={activeCharacterId}
            characters={characters}
            messages={messagesByChar[activeCharacterId] || []}
            memories={memoriesByChar[activeCharacterId] || []}
            styleProfile={styleProfilesByChar[activeCharacterId]}
            matureModeEnabled={matureModeEnabled}
            settings={settings}
            voicePrefs={voicePrefs}
            isThinking={typingByChar[activeCharacterId]}
            chatError={chatErrorByChar[activeCharacterId]}
            playback={playback}
            onSelectCharacter={(id) => openVoiceMode(id)}
            onSendMessage={handleSendMessage}
            onRecordVoiceTurn={handleRecordVoiceTurn}
            onRetryMessage={(msgId) => handleRetryMessage(activeCharacterId, msgId)}
            onVoiceLanguageChange={(voiceLanguage: VoiceLanguage) =>
              void handleUpdateSettings({ ...settings, voiceLanguage })
            }
            onUpdateVoicePrefs={handleUpdateVoicePrefs}
            onOpenTextChat={() => openCharacterChat(activeCharacterId)}
            onNotify={showToast}
          />
        )}

        {activeTab === 'memories' && (
          <MemoriesView
            activeCharacterId={activeCharacterId}
            characters={characters}
            memoriesByChar={memoriesByChar}
            onSelectCharacter={(id) => setActiveCharacterId(id)}
            onAddMemory={(cid, content, cat) => handleAddMemory(cid, content, cat, 'manual')}
            onUpdateMemory={handleUpdateMemory}
            onDeleteMemory={handleDeleteMemory}
            onClearMemories={handleClearMemories}
            onNotify={showToast}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            user={user}
            isSyncing={isSyncing}
            clientId={clientId}
            settings={settings}
            voicePrefs={voicePrefs}
            themePrefs={themePrefs}
            schedule={schedule}
            characters={characters}
            messagesByChar={messagesByChar}
            memoriesByChar={memoriesByChar}
            styleProfilesByChar={styleProfilesByChar}
            matureModeEnabled={matureModeEnabled}
            initialSection={settingsInitialSection}
            initialStyleCharId={activeCharacterId}
            onUpdateSettings={handleUpdateSettings}
            onToggleMatureMode={(enabled: boolean) => {
              setMatureModeEnabled(enabled);
              matureModeRef.current = enabled;
              saveMatureModeEnabled(enabled);
              showToast(
                enabled
                  ? '18+ Mature Mode turned on (private to this device)'
                  : '18+ Mature Mode turned off'
              );
            }}
            onUpdateCharacter={handleUpdateCharacter}
            onUpdateVoicePrefs={handleUpdateVoicePrefs}
            onUpdateThemePrefs={handleUpdateThemePrefs}
            onUpdateSchedule={handleUpdateSchedule}
            onTriggerProactive={handleTriggerProactive}
            onOpenMemories={(id) => {
              setActiveCharacterId(id);
              setActiveTab('memories');
            }}
            onSaveStyleProfile={handleSaveStyleProfile}
            onToggleStyleProfile={handleToggleStyleProfile}
            onDeleteStyleProfile={handleDeleteStyleProfile}
            onClearChat={handleClearChat}
            onClearMemories={handleClearMemories}
            onSignIn={handleSignIn}
            onSignOut={handleSignOut}
            onManualSync={async () => {
              if (user) {
                await hydrateFromCloud(user.uid);
                showToast('Cloud sync complete');
              }
            }}
            onNotify={showToast}
          />
        )}
      </main>

      {/* Bottom Navigation Bar */}
      <nav
        aria-label="Primary navigation"
        className="shrink-0 z-40 border-t border-[#818CF8]/22 glass-bar pb-safe"
      >
        <div className="mx-auto max-w-xl grid grid-cols-5 h-16 items-center px-1 sm:px-2">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            const totalUnread = unreadByChar.male + unreadByChar.female;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  if (item.id === 'chats') {
                    openCharacterChat(activeCharacterId);
                  } else {
                    if (item.id === 'settings') setSettingsInitialSection('all');
                    setActiveTab(item.id);
                  }
                }}
                className={`min-h-[48px] flex flex-col items-center justify-center rounded-2xl transition-all active:scale-95 ${
                  isActive
                    ? 'text-[#F9A8D4]'
                    : 'text-[#968CC2] hover:text-[#F5F3FF]'
                }`}
              >
                <span
                  className={`relative flex items-center justify-center w-10 h-7 rounded-xl transition-all ${
                    isActive
                      ? 'bg-gradient-to-br from-[#312E81]/85 via-[#581C87]/85 to-[#831843]/85 shadow-[0_0_18px_-2px_rgba(236,72,153,0.5)] border border-[#F472B6]/45'
                      : ''
                  }`}
                >
                  <Icon className="w-[19px] h-[19px]" />
                  {item.id === 'chats' && totalUnread > 0 && (
                    <span className="absolute -top-1 -right-1.5 min-w-[16px] h-[16px] px-1 rounded-full bg-gradient-to-r from-[#A855F7] to-[#EC4899] text-[10px] font-bold text-white font-mono-num flex items-center justify-center shadow-[0_0_12px_rgba(236,72,153,0.85)]">
                      {totalUnread > 9 ? '9+' : totalUnread}
                    </span>
                  )}
                </span>
                <span className="mt-0.5 text-[11px] font-medium tracking-tight">
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Profile Settings Modal */}
      {profileModalCharId && (
        <ProfileSettingsModal
          character={characters[profileModalCharId]}
          styleProfile={styleProfilesByChar[profileModalCharId]}
          onOpenWhatsAppImport={() => {
            setActiveCharacterId(profileModalCharId);
            setSettingsInitialSection('whatsapp');
            setProfileModalCharId(null);
            setActiveTab('settings');
          }}
          onClose={() => setProfileModalCharId(null)}
          onSave={handleUpdateCharacter}
          onClearChat={handleClearChat}
          onClearMemories={handleClearMemories}
          onNotify={showToast}
        />
      )}

      {/* Rich Incoming Message Notification Banner */}
      {messageBanner && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-3 left-1/2 -translate-x-1/2 z-50 w-[min(94vw,420px)] neon-notification-banner rounded-2xl p-3 flex items-center gap-3 animate-notification-in"
        >
          <button
            type="button"
            onClick={() => {
              const target = messageBanner.characterId;
              setMessageBanner(null);
              openCharacterChat(target);
            }}
            className="flex-1 min-w-0 flex items-center gap-3 text-left"
          >
            <div className="relative shrink-0 w-11 h-11 rounded-xl overflow-hidden border border-[#F472B6]/55 bg-gradient-to-br from-[#1E1B4B] via-[#4C1D95] to-[#831843] flex items-center justify-center">
              {characters[messageBanner.characterId].photoDataUrl ? (
                <img
                  src={characters[messageBanner.characterId].photoDataUrl || ''}
                  alt={messageBanner.senderName}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <span className="font-display text-sm font-bold text-[#FCE7F3]">
                  {messageBanner.senderName.slice(0, 2).toUpperCase()}
                </span>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-xs">
                <span className="font-display font-bold text-white truncate">
                  {messageBanner.senderName}
                </span>
                <span aria-hidden="true" className="text-[#F472B6]/70">·</span>
                <span className="text-[#F472B6] font-medium shrink-0">New message</span>
              </div>
              <p className="mt-0.5 text-xs sm:text-sm text-[#E9D5FF] line-clamp-2 leading-snug">
                {messageBanner.preview}
              </p>
            </div>
          </button>
          <button
            type="button"
            onClick={() => setMessageBanner(null)}
            className="min-h-[36px] min-w-[36px] rounded-xl flex items-center justify-center text-[#C4B5FD] hover:text-white hover:bg-white/10 transition-colors shrink-0 text-xs"
            aria-label="Dismiss message notification"
          >
            ✕
          </button>
        </div>
      )}

      {/* PWA Update Available Banner */}
      <PWAUpdateBanner
        visible={pwaUpdate.needRefresh}
        isUpdating={pwaUpdate.isUpdating}
        onUpdate={() => void pwaUpdate.applyUpdate()}
        onDismiss={pwaUpdate.dismissUpdate}
      />

      {/* Action Feedback Toast */}
      {toast && (
        <div
          role="status"
          className={`fixed ${pwaUpdate.needRefresh ? 'bottom-[8.75rem]' : 'bottom-20'} left-1/2 -translate-x-1/2 z-50 rounded-2xl neon-toast px-4 py-2.5 text-xs sm:text-sm font-medium text-[#F7F4FF] animate-message-in whitespace-nowrap max-w-[92vw] truncate`}
        >
          {toast}
        </div>
      )}
    </div>
  );
}
