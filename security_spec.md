# Security Specification — MY BEST FRIEND

## 1. Data Invariants
1. **Strict Ownership**: Every document under `/users/{userId}` and its subcollections (`characters`, `messages`, `memories`, `styleProfiles`) belongs exclusively to the verified user whose `request.auth.uid == userId` and `data.ownerId == request.auth.uid`.
2. **Verified Identity**: All reads and writes require `request.auth != null` and `request.auth.token.email_verified == true`.
3. **Character Slot Isolation**: `characterId` is strictly constrained to `'male'` or `'female'`, and documents under `/characters/{characterId}/messages`, `/characters/{characterId}/memories`, and `/characters/{characterId}/styleProfiles` must match their path `characterId`.
4. **Temporal Integrity & Immutability**: `createdAt` must equal `request.time` on creation and remain immutable on updates; `ownerId` and `characterId` are immutable once created.
5. **Bounded Payloads & Privacy**: All strings, enums, numbers, and document IDs are strictly validated for type and `.size()` bounds; zero shadow/ghost fields allowed (`keys().hasAll(...)` + `keys().hasOnly(...)` + `affectedKeys().hasOnly(...)`). Raw WhatsApp chat transcripts are parsed locally, PII-redacted before style extraction, and never persisted to Firestore or disk.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read or write to `/users/uid1/characters/male`.
2. Verified user `uid2` attempting to read or list `/users/uid1/characters/male/messages`.
3. Verified user `uid1` creating `/users/uid1` with `ownerId: "uid2"` (identity spoofing).
4. Unverified email user (`email_verified: false`) attempting to write a `ChatMessage`.
5. Shadow field injection: creating a `UserSettings` doc with `{ ..., isAdmin: true }`.
6. Oversized document ID (`> 128` chars or invalid characters) on `create` or `get`.
7. Creating a `CharacterProfile` at `/users/uid1/characters/robot` (`characterId` not in `['male', 'female']`).
8. Creating a `ChatMessage` under `male` with `characterId: "female"` (cross-character injection).
9. Resource poisoning: creating a `ChatMessage` with `content` exceeding 8000 characters.
10. Client-spoofed `createdAt` timestamp not equal to `request.time`.
11. Updating a `CharacterProfile` and mutating immutable `ownerId` or `createdAt`.
12. Updating a `MemoryItem` with an invalid category (`"Hacked"`) or empty `content`.
13. Creating a `StyleProfile` at an invalid doc ID (`profileId != 'current'`) or with oversized `styleSummary` (`> 500` chars).
14. Verified user `uid2` attempting to read or delete `/users/uid1/characters/male/styleProfiles/current`.
