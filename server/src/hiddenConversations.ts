import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { isRecord } from '../../core/src/isRecord.js';
import {
  HIDDEN_CONVERSATIONS_FILE_NAME,
  HIDDEN_CONVERSATIONS_MAX,
  PIXEL_AGENTS_DIR,
} from './constants.js';
import { writeJsonAtomic } from './jsonFileWatcher.js';
import { isSessionId } from './sessionId.js';

/**
 * The conversations the user hid from the office's lists, as session ids in
 * ~/.pixel-agents/hidden-conversations.json (`{ version: 1, sessionIds }`, in
 * the order they were hidden). Only the office's lists leave them out: the
 * coding agent's transcripts are never touched, so a hidden session still
 * resumes from a terminal. Machine-wide, like conversations.json.
 */

function hiddenPath(): string {
  return path.join(os.homedir(), PIXEL_AGENTS_DIR, HIDDEN_CONVERSATIONS_FILE_NAME);
}

function readHidden(): string[] {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(hiddenPath(), 'utf-8'));
    if (!isRecord(raw) || !Array.isArray(raw.sessionIds)) return [];
    return [...new Set(raw.sessionIds.filter(isSessionId))];
  } catch {
    return [];
  }
}

/**
 * The hidden session ids, read from the file on every call. A missing file,
 * or one of another shape, hides nothing; entries that aren't session ids are
 * left out.
 */
export function hiddenSessionIds(): ReadonlySet<string> {
  return new Set(readHidden());
}

/**
 * Hide `sessionId` from the office's lists (`hidden` true) or list it again
 * (false). Past HIDDEN_CONVERSATIONS_MAX the ids hidden first are dropped.
 *
 * @returns true when the list changed and was saved; false when the session
 * was already in that state, or the write failed (logged).
 */
export function setConversationHidden(sessionId: string, hidden: boolean): boolean {
  const ids = readHidden();
  if (ids.includes(sessionId) === hidden) return false;
  const next = hidden
    ? [...ids, sessionId].slice(-HIDDEN_CONVERSATIONS_MAX)
    : ids.filter((id) => id !== sessionId);
  try {
    writeJsonAtomic(hiddenPath(), { version: 1, sessionIds: next });
    return true;
  } catch (err) {
    console.error('[Pixel Agents] Failed to save hidden conversations:', err);
    return false;
  }
}
