import { Dispatch, SetStateAction } from 'react';
import { ResultGroup, ResultGroupMeta, ChatMessage, SearchResultEventRequest } from '../types';

export type MessageUpdater = Dispatch<SetStateAction<ChatMessage[]>>;

/**
 * Internal A/B configuration echoed back on the request. Stripped before the request reaches
 * consumers: it is unstable (the backend omits it on some pods within a single response) and
 * nothing a consumer should branch on. Everything else passes through untouched, so new
 * backend fields reach consumers without a library change.
 */
const INTERNAL_REQUEST_FIELDS = ['features', 'feature_variants'];

function omitInternalRequestFields(request: Record<string, unknown>): SearchResultEventRequest {
  return Object.fromEntries(
    Object.entries(request).filter(([key]) => !INTERNAL_REQUEST_FIELDS.includes(key)),
  ) as SearchResultEventRequest;
}

export function updateMessageById(
  setMessages: MessageUpdater,
  id: string,
  patch: (msg: ChatMessage) => ChatMessage,
) {
  setMessages((prev) => prev.map((msg) => (msg.id === id ? patch(msg) : msg)));
}

export function handleSearchResult(data: any, assistantId: string, setMessages: MessageUpdater) {
  const request = data?.request;
  const group: ResultGroupMeta = {
    display_name: data?.title ?? '',
    value: request?.params?.term || data?.title || '',
    // Consumers branch on `data.request.term` in `onViewMore` to build the destination URL, so
    // the request is flattened back to the `/v1/intent` shape: its params plus `ids`.
    ...(request && {
      data: {
        request: omitInternalRequestFields({
          ...request.params,
          ...(request.ids && { ids: request.ids }),
        }),
      },
    }),
  };
  const results = data?.response?.results ?? (data?.results ? data.results : [data]);
  // The pod's own id is `response.result_id`; the top-level `result_id` is the turn's id.
  const newGroup: ResultGroup = {
    group,
    searchResults: results,
    ...(data?.response?.result_id && { searchResultId: data.response.result_id }),
    ...(data?.result_id && { intentResultId: data.result_id }),
  };
  updateMessageById(setMessages, assistantId, (msg) => ({
    ...msg,
    status: 'streaming',
    groups: [...(msg.groups || []), newGroup],
  }));
}

/** Returns the message's `route`, e.g. `'customer_support'`, when the agent routed it. */
export function handleMessage(
  data: any,
  assistantId: string,
  setMessages: MessageUpdater,
): string | undefined {
  const route = typeof data?.route === 'string' ? data.route : undefined;
  updateMessageById(setMessages, assistantId, (msg) => ({
    ...msg,
    status: 'streaming',
    text: [msg.text, data?.text].filter(Boolean).join('\n'),
    ...(route && { route }),
  }));
  return route;
}

export function handleFollowUpRefinement(
  data: any,
  assistantId: string,
  setMessages: MessageUpdater,
) {
  const question = typeof data?.question === 'string' ? data.question.trim() : '';
  const options = Array.isArray(data?.options)
    ? data.options.filter((o: unknown): o is string => typeof o === 'string' && o.trim() !== '')
    : [];
  if (question === '' || options.length === 0) return;
  updateMessageById(setMessages, assistantId, (msg) => ({
    ...msg,
    status: 'streaming',
    refinement: { question, options },
  }));
}

export function handleServerError(assistantId: string, setMessages: MessageUpdater) {
  updateMessageById(setMessages, assistantId, (msg) => ({
    ...msg,
    status: 'error',
  }));
}

export function handleStreamEnd(assistantId: string, setMessages: MessageUpdater) {
  updateMessageById(setMessages, assistantId, (msg) => ({ ...msg, status: 'done' }));
}

export function handleStreamError(assistantId: string, setMessages: MessageUpdater) {
  updateMessageById(setMessages, assistantId, (msg) => ({
    ...msg,
    status: 'error',
  }));
}
