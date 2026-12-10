import { useEffect, useRef, useState } from 'react';

import type { Conversation, DirectoryConversations } from '../../../core/src/messages.js';
import {
  CONVERSATIONS_REFRESH_DEBOUNCE_MS,
  CONVERSATIONS_REFRESH_INTERVAL_MS,
} from '../constants.js';
import { transport } from '../transport/index.js';
import type { RowAction } from './ConversationList.js';

/** Messages after which the list may have changed: an agent arrived (its
 *  conversation leaves the list), left (it joins), a reconnect resynced, an
 *  agent's turn started or ended (its transcript now exists, or its title
 *  was written — the desktop sidebar stays open, so nothing else would ask),
 *  a Directory was added, renamed or removed (one section per Directory), or
 *  a conversation was hidden or restored (on this device or another). */
const REFRESH_ON = new Set([
  'agentCreated',
  'agentClosed',
  'existingAgents',
  'agentStatus',
  'directoriesLoaded',
  'conversationsChanged',
]);

export interface ConversationList {
  directories: DirectoryConversations[];
  /** When it arrived (ms): the "ago" times are told from it. */
  receivedAt: number;
}

/** Conversations to list per Directory, where not the default five. */
export type ConversationLimits = Readonly<Record<string, number>>;

/**
 * The sidebar's recent conversations, asked of the server while `open` (the
 * list reads transcripts from disk, so nothing is fetched while it's shut).
 * `limits`: how many a Directory lists ("Show more"); a change asks
 * again at once. Null until the first answer.
 */
export function useConversations(
  open: boolean,
  limits: ConversationLimits = {},
): ConversationList | null {
  const [list, setList] = useState<ConversationList | null>(null);
  const limitsRef = useRef(limits);
  limitsRef.current = limits;
  const limitsKey = JSON.stringify(limits);

  useEffect(() => {
    if (!open) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const request = () => {
      const entries = Object.entries(limitsRef.current);
      transport.send({
        type: 'requestConversations',
        ...(entries.length > 0
          ? { limits: entries.map(([directoryPath, count]) => ({ directoryPath, count })) }
          : {}),
      });
    };
    const unsubscribe = transport.onMessage((msg) => {
      if (msg.type === 'conversationsLoaded') {
        setList({ directories: msg.directories, receivedAt: Date.now() });
      } else if (REFRESH_ON.has(msg.type)) {
        clearTimeout(timer);
        timer = setTimeout(request, CONVERSATIONS_REFRESH_DEBOUNCE_MS);
      }
    });
    request();
    const every = setInterval(request, CONVERSATIONS_REFRESH_INTERVAL_MS);
    return () => {
      clearTimeout(timer);
      clearInterval(every);
      unsubscribe();
    };
  }, [open, limitsKey]);

  return list;
}

/** Resume a past conversation: the server relaunches it as the character its
 *  agent wore (an agentCreated follows, then its terminal). */
export function resumeConversation(sessionId: string, directoryPath: string): void {
  transport.send({ type: 'resumeConversation', sessionId, directoryPath });
}

/**
 * Hide a past conversation from the office's lists (`hidden` true) or list it
 * again (false). Only the office forgets it; the coding agent's session
 * stays. The server answers every office with `conversationsChanged`.
 */
export function setConversationHidden(sessionId: string, hidden: boolean): void {
  transport.send({ type: 'setConversationHidden', sessionId, hidden });
}

/** The hide button of a past conversation's row (a running one has none). */
export function hideAction(conversation: Conversation): RowAction | undefined {
  if (conversation.agentId !== undefined) return undefined;
  return { label: 'Hide', onPress: () => setConversationHidden(conversation.sessionId, true) };
}
