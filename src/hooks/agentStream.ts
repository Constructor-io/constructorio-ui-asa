import type { Dispatch, SetStateAction } from 'react';
import { ChatMessage } from '../types';
import {
  handleFollowUpRefinement,
  handleMessage,
  handleSearchResult,
  handleServerError,
  handleStreamEnd,
  handleStreamError,
  updateMessageById,
} from './asaStreamHandlers';

type SetMessages = Dispatch<SetStateAction<ChatMessage[]>>;

export interface AgentStreamCallbacks {
  /** The `start` event arrived, possibly carrying the server thread id. */
  onStart: (threadId?: string) => void;
  /** Fires once, on the first event with content, for load-started tracking. */
  onLoadStart: (intentResultId?: string) => void;
  /** The stream ended normally (not on a server error, a failure, or a cancel). */
  onFinish: (result: {
    searchResultCount: number;
    intentResultId?: string;
    route?: string;
  }) => void;
}

export interface AgentStreamHandle {
  /** The assistant message this stream writes into, so a cancel can settle the right one. */
  assistantId: string;
  /** Stop reading; the pending `done` settles without touching the assistant message. */
  cancel: () => void;
  done: Promise<void>;
}

/** Where a running answer goes: the chat showing its conversation, or the background. */
export interface TurnOwner {
  setMessages: SetMessages;
  onStart: (threadId?: string) => void;
  /** The stream ended, failed or was cancelled. */
  onDone: () => void;
}

/** An answer being read; its owner can change mid-stream, so leaving the chat does not stop it. */
export interface LiveTurn extends AgentStreamHandle {
  owner: TurnOwner;
  /** The assistant message as streamed so far, whoever shows it. */
  assistant: ChatMessage;
  /** From the `start` event. */
  serverThreadId?: string;
}

/**
 * Drains an agent stream into the assistant message identified by `assistantId`. A rejected
 * request (e.g. a 400 or 422 before any event) fails the answer like a broken stream.
 */
export function readAgentStream(
  request: Promise<ReadableStream>,
  assistantId: string,
  setMessages: SetMessages,
  callbacks: AgentStreamCallbacks,
): AgentStreamHandle {
  let reader: ReadableStreamDefaultReader | undefined;
  let cancelled = false;
  let intentResultId: string | undefined;
  let loadStartFired = false;
  let groupCount = 0;
  let route: string | undefined;

  const patchAssistant = (patch: Partial<ChatMessage>) => {
    updateMessageById(setMessages, assistantId, (m) => ({ ...m, ...patch }));
  };

  const fireLoadStart = () => {
    if (loadStartFired) return;
    loadStartFired = true;
    callbacks.onLoadStart(intentResultId);
  };

  const done = (async () => {
    try {
      reader = (await request).getReader();
      // Cancelled while the request was in flight: the SDK cannot abort it, so drop the stream now.
      if (cancelled) reader.cancel().catch(() => {});
      while (!cancelled) {
        // eslint-disable-next-line no-await-in-loop
        const res = await reader.read();
        if (cancelled) break;
        if (res.done) {
          handleStreamEnd(assistantId, setMessages);
          callbacks.onFinish({ searchResultCount: groupCount, intentResultId, route });
          break;
        }

        const { event, data } = res.value;
        // `result_id` is the turn's id, the same value `/v1/intent` sent as `intent_result_id`.
        if (!intentResultId && data?.result_id) {
          intentResultId = data.result_id;
          patchAssistant({ intentResultId });
        }

        if (event === 'start') {
          if (data?.thread_id) patchAssistant({ threadId: data.thread_id });
          callbacks.onStart(data?.thread_id);
          fireLoadStart();
        } else if (event === 'item_results') {
          fireLoadStart();
          groupCount += 1;
          handleSearchResult(data, assistantId, setMessages);
        } else if (event === 'message') {
          fireLoadStart();
          route = handleMessage(data, assistantId, setMessages);
        } else if (event === 'follow_up_refinement') {
          fireLoadStart();
          handleFollowUpRefinement(data, assistantId, setMessages);
        } else if (event === 'server_error') {
          handleServerError(assistantId, setMessages);
          break;
        }
      }
    } catch {
      if (!cancelled) handleStreamError(assistantId, setMessages);
    } finally {
      // Cancelling an errored stream rejects with the stored error; nothing here needs it.
      if (!cancelled) reader?.cancel().catch(() => {});
    }
  })();

  return {
    assistantId,
    done,
    cancel: () => {
      cancelled = true;
      reader?.cancel().catch(() => {});
    },
  };
}

export interface TurnCallbacks {
  onLoadStart: AgentStreamCallbacks['onLoadStart'];
  /** As `AgentStreamCallbacks.onFinish`, with the server thread the answer belongs to. */
  onFinish: (
    result: Parameters<AgentStreamCallbacks['onFinish']>[0] & { threadId?: string },
  ) => void;
}

/** Streams into `assistant`, reporting to the owner `createOwner` returns for the new turn. */
export function startTurn(
  request: Promise<ReadableStream>,
  assistant: ChatMessage,
  createOwner: (turn: LiveTurn) => TurnOwner,
  callbacks: TurnCallbacks,
): LiveTurn {
  const turn = { assistant } as LiveTurn;
  turn.owner = createOwner(turn);
  const handle = readAgentStream(
    request,
    assistant.id,
    (action) => {
      if (typeof action === 'function') [turn.assistant] = action([turn.assistant]);
      turn.owner.setMessages(action);
    },
    {
      onLoadStart: callbacks.onLoadStart,
      onFinish: (result) => callbacks.onFinish({ ...result, threadId: turn.serverThreadId }),
      onStart: (threadId) => {
        if (threadId) turn.serverThreadId = threadId;
        turn.owner.onStart(threadId);
      },
    },
  );
  Object.assign(turn, handle);
  handle.done.then(() => turn.owner.onDone());
  return turn;
}
