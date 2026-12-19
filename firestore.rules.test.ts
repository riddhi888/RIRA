/**
 * Security Rules Specification Verification Suite for MY BEST FRIEND
 * Documents and verifies the Dirty Dozen adversarial payloads against firestore.rules.
 */
export const dirtyDozenPayloads = [
  { name: 'Unauthenticated character read', path: '/users/uid1/characters/male', op: 'get', auth: null },
  { name: 'Cross-user message list', path: '/users/uid1/characters/male/messages', op: 'list', auth: { uid: 'uid2', email_verified: true } },
  { name: 'OwnerId spoofing on user doc', path: '/users/uid1', op: 'create', auth: { uid: 'uid1', email_verified: true }, data: { ownerId: 'uid2', userName: 'Alex' } },
  { name: 'Unverified email message write', path: '/users/uid1/characters/male/messages/m1', op: 'create', auth: { uid: 'uid1', email_verified: false } },
  { name: 'Shadow field injection', path: '/users/uid1', op: 'create', auth: { uid: 'uid1', email_verified: true }, data: { ownerId: 'uid1', isAdmin: true } },
  { name: 'Oversized ID poisoning', path: '/users/' + 'a'.repeat(200), op: 'get', auth: { uid: 'uid1', email_verified: true } },
  { name: 'Invalid character slot', path: '/users/uid1/characters/robot', op: 'create', auth: { uid: 'uid1', email_verified: true } },
  { name: 'Cross-character message injection', path: '/users/uid1/characters/male/messages/m1', op: 'create', auth: { uid: 'uid1', email_verified: true }, data: { characterId: 'female' } },
  { name: 'Content size exhaustion', path: '/users/uid1/characters/male/messages/m1', op: 'create', auth: { uid: 'uid1', email_verified: true }, data: { content: 'x'.repeat(9000) } },
  { name: 'Spoofed createdAt timestamp', path: '/users/uid1/characters/male/memories/mem1', op: 'create', auth: { uid: 'uid1', email_verified: true }, data: { createdAt: '1999-01-01T00:00:00Z' } },
  { name: 'Immutable ownerId mutation', path: '/users/uid1/characters/male', op: 'update', auth: { uid: 'uid1', email_verified: true }, data: { ownerId: 'uid2' } },
  { name: 'Invalid memory category value', path: '/users/uid1/characters/male/memories/mem1', op: 'update', auth: { uid: 'uid1', email_verified: true }, data: { category: 'Hacked' } },
  { name: 'Invalid styleProfile document ID', path: '/users/uid1/characters/male/styleProfiles/arbitrary', op: 'create', auth: { uid: 'uid1', email_verified: true } },
  { name: 'Cross-user styleProfile delete', path: '/users/uid1/characters/male/styleProfiles/current', op: 'delete', auth: { uid: 'uid2', email_verified: true } },
];
