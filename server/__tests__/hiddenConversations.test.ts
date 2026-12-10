import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

import {
  HIDDEN_CONVERSATIONS_FILE_NAME,
  HIDDEN_CONVERSATIONS_MAX,
  PIXEL_AGENTS_DIR,
} from '../src/constants.js';
import { hiddenSessionIds, setConversationHidden } from '../src/hiddenConversations.js';
import { isSessionId } from '../src/sessionId.js';

/**
 * The conversations the user hid from the office's lists: session ids kept in
 * ~/.pixel-agents/hidden-conversations.json, the transcripts left alone.
 */

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const file = () => path.join(os.homedir(), PIXEL_AGENTS_DIR, HIDDEN_CONVERSATIONS_FILE_NAME);

describe('hidden conversations', () => {
  it('hides and restores a session, saving only on a change', () => {
    expect(hiddenSessionIds().size).toBe(0);
    expect(setConversationHidden(uuid(1), true)).toBe(true);
    expect(setConversationHidden(uuid(1), true)).toBe(false);
    expect([...hiddenSessionIds()]).toEqual([uuid(1)]);
    expect(JSON.parse(fs.readFileSync(file(), 'utf-8'))).toEqual({
      version: 1,
      sessionIds: [uuid(1)],
    });
    expect(setConversationHidden(uuid(1), false)).toBe(true);
    expect(setConversationHidden(uuid(1), false)).toBe(false);
    expect(hiddenSessionIds().size).toBe(0);
  });

  it('reads a broken or foreign file as nothing hidden, and the next hide rewrites it', () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    for (const body of ['{not json', '[]', '{"version":1,"sessionIds":"x"}']) {
      fs.writeFileSync(file(), body);
      expect(hiddenSessionIds().size).toBe(0);
    }
    fs.writeFileSync(file(), JSON.stringify({ version: 1, sessionIds: [uuid(2), '--flag', 7] }));
    expect([...hiddenSessionIds()]).toEqual([uuid(2)]);
    expect(setConversationHidden(uuid(3), true)).toBe(true);
    expect([...hiddenSessionIds()]).toEqual([uuid(2), uuid(3)]);
  });

  it('keeps the newest HIDDEN_CONVERSATIONS_MAX', () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    const full = Array.from({ length: HIDDEN_CONVERSATIONS_MAX }, (_, i) => uuid(i));
    fs.writeFileSync(file(), JSON.stringify({ version: 1, sessionIds: full }));
    setConversationHidden(uuid(HIDDEN_CONVERSATIONS_MAX), true);
    const ids = [...hiddenSessionIds()];
    expect(ids).toHaveLength(HIDDEN_CONVERSATIONS_MAX);
    expect(ids[0]).toBe(uuid(1));
    expect(ids.at(-1)).toBe(uuid(HIDDEN_CONVERSATIONS_MAX));
  });

  it('isSessionId takes only UUIDs', () => {
    expect(isSessionId(uuid(1))).toBe(true);
    expect(isSessionId('--resume')).toBe(false);
    expect(isSessionId(1)).toBe(false);
  });
});
