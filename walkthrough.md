# Security Summary

**Reviewed Files**: 19
**Issues Resolved**: 5

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Push Notification Endpoint Checks | `server.ts`, `server-scheduler.ts` | 820 | `POST /api/push/subscribe` accepted any `https://` URL, which could let a caller point server-side push delivery at internal or untrusted addresses. | High | Fixed | Added `isValidPushEndpoint` to parse URLs strictly, block local/private/IP hosts and embedded credentials, and allow only trusted browser push domains during both subscription and delivery. |
| Scheduler Payload & Storage Bounds | `server.ts`, `server-scheduler.ts` | 886 | `POST /api/schedule/register` did not validate nested `schedule.characters` objects or clamp stored histories, memories, push subscriptions, and total client records. | Medium | Fixed | Added strict nested object checks, field sanitization and length limits, per-client subscription/delivery caps, and oldest-client eviction when reaching the 500-client store limit. |
| Database Read Checks | `firestore.rules` | 86 | Document existence checks (`getDoc`) on first-time user profiles and new memories evaluated `existing().ownerId` when the document did not exist yet, blocking initial cloud sync creation. | High | Fixed | Updated all four `allow get` rules to permit existence checks when `resource == null` while requiring `existing().ownerId == request.auth.uid` on existing records, verified with Firestore rules lint. |
| Scheduler Key Validation | `server-scheduler.ts` | 92 | Client schedule lookup accepted reserved object keys such as `__proto__` and `constructor` because they matched `[a-zA-Z0-9_-]`. | Medium | Fixed | Added an explicit reserved-key blocklist in `isValidClientId`, switched the scheduler client store to a null-prototype dictionary with `Object.prototype.hasOwnProperty` lookups, and verified HTTP `400` rejection. |
| API Input, Timeouts & Log Redaction | `server.ts` | 516 | Chat, transcription, and proactive routes needed stricter input bounds, bounded Gemini request timeouts, and secret redaction across error logs. | Medium | Fixed | Added character/history/memory clamping, `audio/*` MIME validation, 45-second server timeouts with free-tier model fallback, baseline response security headers, and `AIza...` log redaction. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Gemini API Key Isolation | `server.ts` | `GEMINI_API_KEY` is read strictly on the Node.js server via `process.env.GEMINI_API_KEY` and verified absent from all client source files and compiled `dist/` bundles. |
| Isolated Character Vaults | `firestore.rules` | Enforces verified Firebase Auth (`email_verified == true`), strict `ownerId == request.auth.uid`, and `'male'` / `'female'` path-to-field matching so neither companion can read or write the other's messages or memories. |
| Production Build & Secrets Hygiene | `.gitignore` | `.env*` (excluding `.env.example`) and `.data/` (server scheduler store & VAPID private key) are excluded from version control and client builds. |

## PoC Verification

### Untrusted Push Notification Endpoint Validation
#### Summary
| Field | Value |
|---|---|
| Issue Type | Outbound Push URL Validation |
| Impact | High |
| Affected File | `server.ts:820`, `server-scheduler.ts:119` |
| Test Scenario | `POST /api/push/subscribe` with internal URLs such as `https://127.0.0.1:8000/test` and `https://169.254.169.254/latest/meta-data/` |

#### How It Was Fixed
`isValidPushEndpoint` parses the URL, requires `https:` with no credentials or non-443 port, blocks localhost/IP/internal addresses, and requires a match against trusted browser push providers (`fcm.googleapis.com`, `push.services.mozilla.com`, `push.apple.com`, `notify.windows.com`, `push.samsungosp.com`, `push.services.opera.com`). The same check runs again before `webpush.sendNotification`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `POST /api/push/subscribe` receives `{ clientId: "client_test_1", subscription: { endpoint: "https://127.0.0.1:8000/test", ... } }` at `server.ts:813`. | Input enters route handler |
| 2 | `isValidPushEndpoint(subscription?.endpoint)` rejects the non-443 port, IP literal hostname, and non-allowlisted domain at `server-scheduler.ts:119`. | Returns `false` |
| 3 | Route returns `400 Bad Request` (`{ error: "Valid clientId and trusted HTTPS browser push subscription are required." }`) without saving or contacting the URL. | **Handled Safely** |

### Reserved Client ID Key Injection in Autonomous Scheduler
#### Summary
| Field | Value |
|---|---|
| Issue Type | Reserved Key / Store Lookup Bypass |
| Impact | Medium |
| Affected File | `server-scheduler.ts:92` |
| Test Scenario | `POST /api/schedule/register` with `{ "clientId": "__proto__", ... }` |

#### How It Was Fixed
`isValidClientId` rejects reserved object property names (`__proto__`, `constructor`, `prototype`, `toString`, `valueOf`), and the scheduler store uses a null-prototype map (`Object.create(null)`) with `hasOwnProperty` checks.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `POST /api/schedule/register` receives `{ clientId: "__proto__" }` at `server.ts:874`. | Input enters route handler |
| 2 | `isValidClientId(clientId)` checks `RESERVED_CLIENT_KEYS.has("__proto__")` at `server-scheduler.ts:114`. | Returns `false` |
| 3 | Route returns `400 Bad Request` (`{ error: "Valid clientId, schedule, and characters are required." }`) without touching the store. | **Handled Safely** |

### First-Time Document Creation & Ownership Check in Firestore Rules
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Document Existence Guard in Security Rules |
| Impact | High |
| Affected File | `firestore.rules:86` |
| Test Scenario | `getDoc(doc(db, 'users', uid))` for a newly signed-in verified user before their `users/{uid}` document exists |

#### How It Was Fixed
Updated `allow get` on `users`, `characters`, `messages`, and `memories` to verify `isOwner(userId) && (resource == null || existing().ownerId == request.auth.uid)`, validated with `@firebase/eslint-plugin-security-rules`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Signed-in verified user (`request.auth.uid == userId`) calls `getDoc` on non-existent `users/{userId}` from `src/firebase.ts:127`. | Request enters Firestore rules |
| 2 | `isValidId(userId) && isOwner(userId)` passes and `resource == null` evaluates `true` at `firestore.rules:86`. | Existence check allowed; other users still blocked |
| 3 | Client proceeds to `setDoc` with `ownerId: uid` and `createdAt: serverTimestamp()`, which passes `allow create`. | **Handled Safely** |
