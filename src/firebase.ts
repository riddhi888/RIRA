import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  initializeFirestore,
  limit,
  orderBy,
  persistentLocalCache,
  persistentMultipleTabManager,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import {
  FIELD_LIMITS,
  STYLE_FIELD_LIMITS,
  type CharacterId,
  type CharacterProfile,
  type ChatMessage,
  type MemoryItem,
  type UserSettings,
  type WhatsAppStyleProfile,
} from './types';

const app = initializeApp(firebaseConfig);
function createFirestoreDb() {
  try {
    return initializeFirestore(
      app,
      {
        experimentalAutoDetectLongPolling: true,
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    try {
      return initializeFirestore(
        app,
        {
          experimentalAutoDetectLongPolling: true,
        },
        firebaseConfig.firestoreDatabaseId
      );
    } catch {
      return getFirestore(app, firebaseConfig.firestoreDatabaseId);
    }
  }
}

export const db = createFirestoreDb();
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let onlineRetryRegistered = false;

function scheduleOnlineRetry(): void {
  if (onlineRetryRegistered || typeof window === 'undefined') return;
  onlineRetryRegistered = true;
  window.addEventListener(
    'online',
    () => {
      onlineRetryRegistered = false;
      void testConnection();
    },
    { once: true }
  );
}

function isTransientOfflineError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = 'code' in error ? String((error as { code?: unknown }).code) : '';
  const message =
    error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    message.includes('the client is offline') ||
    message.includes('could not reach cloud firestore backend')
  );
}

export async function testConnection(attempt = 0): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    scheduleOnlineRetry();
    return false;
  }

  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (isTransientOfflineError(error)) {
      if (attempt < 1) {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        return testConnection(attempt + 1);
      }
      scheduleOnlineRetry();
      console.warn(
        'Firestore is currently unreachable; operating with local offline cache until connection resumes.'
      );
      return false;
    }
    // Permission denied on test/connection confirms Firestore server is reachable
    return true;
  }
}

void testConnection();

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

function clampString(value: string, max: number, fallback = ''): string {
  const trimmed = (value || fallback).trim();
  return trimmed.slice(0, max);
}

export async function syncUserSettingsToCloud(uid: string, settings: UserSettings): Promise<void> {
  const path = `users/${uid}`;
  const docRef = doc(db, 'users', uid);
  try {
    const snap = await getDoc(docRef);
    const payload = {
      userName: clampString(settings.userName, FIELD_LIMITS.USER_NAME_MAX, 'Friend'),
      preferredLanguage: settings.preferredLanguage,
      voiceLanguage: settings.voiceLanguage,
      updatedAt: serverTimestamp(),
    };
    if (snap.exists()) {
      await updateDoc(docRef, payload);
    } else {
      await setDoc(docRef, {
        ownerId: uid,
        ...payload,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchUserSettingsFromCloud(uid: string): Promise<UserSettings | null> {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      userName: String(data.userName || 'Friend'),
      preferredLanguage: data.preferredLanguage || 'auto',
      voiceLanguage: data.voiceLanguage || 'en-US',
    };
  } catch (error) {
    // Document may not exist yet for first-time user, or permission check if unverified
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('Missing or insufficient permissions')) {
      handleFirestoreError(error, OperationType.GET, path);
    }
    return null;
  }
}

export async function saveCharacterProfileToCloud(
  uid: string,
  profile: CharacterProfile
): Promise<void> {
  const path = `users/${uid}/characters/${profile.id}`;
  const docRef = doc(db, 'users', uid, 'characters', profile.id);
  try {
    const snap = await getDoc(docRef);
    const editableFields = {
      name: clampString(profile.name, FIELD_LIMITS.CHARACTER_NAME_MAX, profile.id === 'male' ? 'Male Chat' : 'Female Chat'),
      gender: profile.gender,
      statusText: clampString(profile.statusText, FIELD_LIMITS.STATUS_TEXT_MAX, 'Online'),
      personality: clampString(profile.personality, FIELD_LIMITS.PERSONALITY_MAX, 'Supportive best friend'),
      tone: clampString(profile.tone, FIELD_LIMITS.TONE_MAX, 'Warm and friendly'),
      bio: (profile.bio || '').trim().slice(0, FIELD_LIMITS.BIO_MAX),
      preferredLanguage: profile.preferredLanguage,
      updatedAt: serverTimestamp(),
    };

    if (snap.exists()) {
      await updateDoc(docRef, editableFields);
    } else {
      await setDoc(docRef, {
        ownerId: uid,
        characterId: profile.id,
        ...editableFields,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchCharacterProfilesFromCloud(
  uid: string
): Promise<Partial<Record<CharacterId, Omit<CharacterProfile, 'photoDataUrl'>>>> {
  const path = `users/${uid}/characters`;
  try {
    const q = query(collection(db, 'users', uid, 'characters'), limit(10));
    const snap = await getDocs(q);
    const result: Partial<Record<CharacterId, Omit<CharacterProfile, 'photoDataUrl'>>> = {};
    snap.forEach((docSnap) => {
      const data = docSnap.data();
      const id = data.characterId as CharacterId;
      if (id === 'male' || id === 'female') {
        result[id] = {
          id,
          name: String(data.name || ''),
          gender: id,
          statusText: String(data.statusText || 'Online'),
          personality: String(data.personality || ''),
          tone: String(data.tone || ''),
          bio: String(data.bio || ''),
          preferredLanguage: data.preferredLanguage || 'auto',
          updatedAt: Date.now(),
        };
      }
    });
    return result;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function addChatMessageToCloud(
  uid: string,
  message: ChatMessage
): Promise<void> {
  const path = `users/${uid}/characters/${message.characterId}/messages/${message.id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'characters', message.characterId, 'messages', message.id), {
      ownerId: uid,
      characterId: message.characterId,
      role: message.role,
      content: clampString(message.content, FIELD_LIMITS.MESSAGE_CONTENT_MAX, '...'),
      clientTimestamp: message.timestamp,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteChatMessageFromCloud(
  uid: string,
  characterId: CharacterId,
  messageId: string
): Promise<void> {
  const path = `users/${uid}/characters/${characterId}/messages/${messageId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'characters', characterId, 'messages', messageId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function clearCharacterMessagesInCloud(
  uid: string,
  characterId: CharacterId
): Promise<void> {
  const path = `users/${uid}/characters/${characterId}/messages`;
  try {
    while (true) {
      const q = query(collection(db, 'users', uid, 'characters', characterId, 'messages'), limit(200));
      const snap = await getDocs(q);
      if (snap.empty) break;
      const batch = writeBatch(db);
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      if (snap.size < 200) break;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function fetchChatMessagesFromCloud(
  uid: string,
  characterId: CharacterId
): Promise<ChatMessage[]> {
  const path = `users/${uid}/characters/${characterId}/messages`;
  try {
    const q = query(
      collection(db, 'users', uid, 'characters', characterId, 'messages'),
      orderBy('clientTimestamp', 'asc'),
      limit(150)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        characterId,
        role: data.role === 'user' ? 'user' : 'assistant',
        content: String(data.content || ''),
        timestamp: Number(data.clientTimestamp || Date.now()),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveMemoryToCloud(uid: string, memory: MemoryItem): Promise<void> {
  const path = `users/${uid}/characters/${memory.characterId}/memories/${memory.id}`;
  const docRef = doc(db, 'users', uid, 'characters', memory.characterId, 'memories', memory.id);
  try {
    const snap = await getDoc(docRef);
    const editableFields = {
      content: clampString(memory.content, FIELD_LIMITS.MEMORY_CONTENT_MAX, 'Shared moment'),
      category: memory.category,
      pinned: Boolean(memory.pinned),
      updatedAt: serverTimestamp(),
    };
    if (snap.exists()) {
      await updateDoc(docRef, editableFields);
    } else {
      await setDoc(docRef, {
        ownerId: uid,
        characterId: memory.characterId,
        ...editableFields,
        source: memory.source,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteMemoryFromCloud(
  uid: string,
  characterId: CharacterId,
  memoryId: string
): Promise<void> {
  const path = `users/${uid}/characters/${characterId}/memories/${memoryId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'characters', characterId, 'memories', memoryId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function clearCharacterMemoriesInCloud(
  uid: string,
  characterId: CharacterId
): Promise<void> {
  const path = `users/${uid}/characters/${characterId}/memories`;
  try {
    while (true) {
      const q = query(collection(db, 'users', uid, 'characters', characterId, 'memories'), limit(200));
      const snap = await getDocs(q);
      if (snap.empty) break;
      const batch = writeBatch(db);
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      if (snap.size < 200) break;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function fetchMemoriesFromCloud(
  uid: string,
  characterId: CharacterId
): Promise<MemoryItem[]> {
  const path = `users/${uid}/characters/${characterId}/memories`;
  try {
    const q = query(
      collection(db, 'users', uid, 'characters', characterId, 'memories'),
      limit(100)
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        const createdMs = data.createdAt?.toMillis ? data.createdAt.toMillis() : Date.now();
        const updatedMs = data.updatedAt?.toMillis ? data.updatedAt.toMillis() : createdMs;
        return {
          id: d.id,
          characterId,
          content: String(data.content || ''),
          category: data.category || 'Personal',
          pinned: Boolean(data.pinned),
          source: data.source === 'auto' ? 'auto' : 'manual',
          createdAt: createdMs,
          updatedAt: updatedMs,
        } as MemoryItem;
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveStyleProfileToCloud(
  uid: string,
  profile: WhatsAppStyleProfile
): Promise<void> {
  const path = `users/${uid}/characters/${profile.characterId}/styleProfiles/current`;
  const docRef = doc(db, 'users', uid, 'characters', profile.characterId, 'styleProfiles', 'current');
  try {
    const snap = await getDoc(docRef);
    const editableFields = {
      enabled: Boolean(profile.enabled),
      speakerLabel: clampString(
        profile.speakerLabel,
        STYLE_FIELD_LIMITS.SPEAKER_LABEL_MAX,
        'Imported Style'
      ),
      fileName: clampString(profile.fileName, STYLE_FIELD_LIMITS.FILE_NAME_MAX, 'chat.txt'),
      messageCountAnalyzed: Math.max(0, Math.round(Number(profile.messageCountAnalyzed) || 0)),
      avgWordsPerMessage: Math.max(0, Number(profile.avgWordsPerMessage) || 0),
      speakingPatterns: (profile.speakingPatterns || '')
        .trim()
        .slice(0, STYLE_FIELD_LIMITS.SPEAKING_PATTERNS_MAX),
      vocabulary: (profile.vocabulary || '').trim().slice(0, STYLE_FIELD_LIMITS.VOCABULARY_MAX),
      bengaliBanglishStyle: (profile.bengaliBanglishStyle || '')
        .trim()
        .slice(0, STYLE_FIELD_LIMITS.BENGALI_BANGLISH_MAX),
      humorAndTeasing: (profile.humorAndTeasing || '')
        .trim()
        .slice(0, STYLE_FIELD_LIMITS.HUMOR_TEASING_MAX),
      caringExpressions: (profile.caringExpressions || '')
        .trim()
        .slice(0, STYLE_FIELD_LIMITS.CARING_EXPRESSIONS_MAX),
      emotionalCommunication: (profile.emotionalCommunication || '')
        .trim()
        .slice(0, STYLE_FIELD_LIMITS.EMOTIONAL_COMM_MAX),
      messageLengthAndReplyPatterns: (profile.messageLengthAndReplyPatterns || '')
        .trim()
        .slice(0, STYLE_FIELD_LIMITS.LENGTH_REPLY_MAX),
      emojiHabits: (profile.emojiHabits || '').trim().slice(0, STYLE_FIELD_LIMITS.EMOJI_HABITS_MAX),
      styleSummary: clampString(
        profile.styleSummary,
        STYLE_FIELD_LIMITS.STYLE_SUMMARY_MAX,
        'Natural conversational friend style.'
      ),
      importedAt: Math.max(1, Number(profile.importedAt) || Date.now()),
      updatedAt: serverTimestamp(),
    };

    if (snap.exists()) {
      await updateDoc(docRef, editableFields);
    } else {
      await setDoc(docRef, {
        ownerId: uid,
        characterId: profile.characterId,
        ...editableFields,
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchStyleProfileFromCloud(
  uid: string,
  characterId: CharacterId
): Promise<WhatsAppStyleProfile | null> {
  const path = `users/${uid}/characters/${characterId}/styleProfiles/current`;
  try {
    const snap = await getDoc(
      doc(db, 'users', uid, 'characters', characterId, 'styleProfiles', 'current')
    );
    if (!snap.exists()) return null;
    const data = snap.data();
    const updatedMs = data.updatedAt?.toMillis ? data.updatedAt.toMillis() : Date.now();
    return {
      characterId,
      enabled: data.enabled !== false,
      speakerLabel: String(data.speakerLabel || 'Imported Style').slice(
        0,
        STYLE_FIELD_LIMITS.SPEAKER_LABEL_MAX
      ),
      fileName: String(data.fileName || 'chat.txt').slice(0, STYLE_FIELD_LIMITS.FILE_NAME_MAX),
      messageCountAnalyzed: Math.max(0, Number(data.messageCountAnalyzed) || 0),
      avgWordsPerMessage: Math.max(0, Number(data.avgWordsPerMessage) || 0),
      speakingPatterns: String(data.speakingPatterns || '').slice(
        0,
        STYLE_FIELD_LIMITS.SPEAKING_PATTERNS_MAX
      ),
      vocabulary: String(data.vocabulary || '').slice(0, STYLE_FIELD_LIMITS.VOCABULARY_MAX),
      bengaliBanglishStyle: String(data.bengaliBanglishStyle || '').slice(
        0,
        STYLE_FIELD_LIMITS.BENGALI_BANGLISH_MAX
      ),
      humorAndTeasing: String(data.humorAndTeasing || '').slice(
        0,
        STYLE_FIELD_LIMITS.HUMOR_TEASING_MAX
      ),
      caringExpressions: String(data.caringExpressions || '').slice(
        0,
        STYLE_FIELD_LIMITS.CARING_EXPRESSIONS_MAX
      ),
      emotionalCommunication: String(data.emotionalCommunication || '').slice(
        0,
        STYLE_FIELD_LIMITS.EMOTIONAL_COMM_MAX
      ),
      messageLengthAndReplyPatterns: String(data.messageLengthAndReplyPatterns || '').slice(
        0,
        STYLE_FIELD_LIMITS.LENGTH_REPLY_MAX
      ),
      emojiHabits: String(data.emojiHabits || '').slice(0, STYLE_FIELD_LIMITS.EMOJI_HABITS_MAX),
      styleSummary: String(data.styleSummary || '').slice(0, STYLE_FIELD_LIMITS.STYLE_SUMMARY_MAX),
      importedAt: Math.max(1, Number(data.importedAt) || updatedMs),
      updatedAt: updatedMs,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('Missing or insufficient permissions')) {
      handleFirestoreError(error, OperationType.GET, path);
    }
    return null;
  }
}

export async function deleteStyleProfileFromCloud(
  uid: string,
  characterId: CharacterId
): Promise<void> {
  const path = `users/${uid}/characters/${characterId}/styleProfiles/current`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'characters', characterId, 'styleProfiles', 'current'));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}
