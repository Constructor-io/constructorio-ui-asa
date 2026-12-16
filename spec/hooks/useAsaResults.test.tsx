import React from 'react';
import { renderHook, act, waitFor } from '@testing-library/react';
import ConstructorIOClient from '@constructor-io/constructorio-client-javascript';
import useAsaResults from '../../src/hooks/useAsaResults';
import CioAsaProvider from '../../src/components/CioAsaProvider/CioAsaProvider';
import { LIBRARY_TAG } from '../../src/utils/libraryTag';
import { DEMO_API_KEY } from '../../src/constants';
import {
  chatRequest,
  createMockCioClient,
  createPendingStream,
  StreamEvent,
} from '../local_examples/mockCioClient';

function renderUseAsaResults(cioClient: ConstructorIOClient) {
  return renderHook(() => useAsaResults(), {
    wrapper: ({ children }) => (
      <CioAsaProvider cioClient={cioClient} staticRequestConfigs={{ domain: 'chatbot' }}>
        {children}
      </CioAsaProvider>
    ),
  });
}

describe('useAsaResults', () => {
  // Silence the intentional error thrown by the "outside provider" cases.
  let errorSpy: jest.SpyInstance;
  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    errorSpy.mockRestore();
  });

  it('writes nothing to browser storage when persistence is off, not even on pagehide', async () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    const { client } = createMockCioClient({
      events: [{ event: 'message', data: { text: 'Hi' } }],
    });
    const { result } = renderUseAsaResults(client);

    act(() => result.current.sendMessage('hello'));
    await waitFor(() => expect(result.current.isStreaming).toBe(false));
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });

    const keys = [window.localStorage, window.sessionStorage].flatMap((storage) =>
      Array.from({ length: storage.length }, (_, i) => storage.key(i)),
    );
    expect(keys.filter((key) => key?.startsWith('cio-asa'))).toEqual([]);
  });

  describe('guards', () => {
    it('throws when used outside a CioAsaProvider', () => {
      expect(() => renderHook(() => useAsaResults())).toThrow(
        /must be used within a CioAsaProvider/,
      );
    });

    it('throws when the provider has no cioClient', () => {
      expect(() =>
        renderHook(() => useAsaResults(), {
          wrapper: ({ children }) => (
            // no apiKey and no cioClient -> useCioClient throws first
            <CioAsaProvider cioClient={null}>{children}</CioAsaProvider>
          ),
        }),
      ).toThrow();
    });

    it('throws when a client is present but domain is missing', () => {
      const { client } = createMockCioClient({ events: [] });
      expect(() =>
        renderHook(() => useAsaResults(), {
          wrapper: ({ children }) => (
            // Valid client, but no domain -> useAsaResults guard fires.
            // eslint-disable-next-line @typescript-eslint/ban-ts-comment
            // @ts-expect-error intentionally omitting the required `domain` to hit the guard
            <CioAsaProvider cioClient={client} staticRequestConfigs={{}}>
              {children}
            </CioAsaProvider>
          ),
        }),
      ).toThrow(/requires a configured cioClient and domain/);
    });
  });

  describe('sendMessage', () => {
    it('ignores empty / whitespace-only input', () => {
      const { client, getChatInsights } = createMockCioClient({ events: [] });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('   '));
      expect(getChatInsights).not.toHaveBeenCalled();
      expect(result.current.messages).toHaveLength(0);
    });

    it('appends a user and assistant message and asks for chat insights from the home page', async () => {
      const { client, getChatInsights } = createMockCioClient({
        events: [{ event: 'message', data: { text: 'Hi there' } }],
      });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('hello'));

      expect(getChatInsights).toHaveBeenCalledWith({
        shopperInput: 'hello',
        domain: 'chatbot',
        pageContext: { pageType: 'home' },
      });
      expect(result.current.messages[0]).toMatchObject({ role: 'user', text: 'hello' });
      expect(result.current.messages[1]).toMatchObject({ role: 'assistant' });

      await waitFor(() => expect(result.current.messages[1].text).toBe('Hi there'));
      await waitFor(() => expect(result.current.isStreaming).toBe(false));
    });

    it('forwards the chat params, sends preFilterExpression through qs and drops the ones chat ignores', async () => {
      const { client, getChatInsights } = createMockCioClient({ events: [] });
      const preFilterExpression = { name: 'brand', value: 'Acme' };
      const { result } = renderHook(() => useAsaResults(), {
        wrapper: ({ children }) => (
          <CioAsaProvider
            cioClient={client}
            staticRequestConfigs={{
              domain: 'chatbot',
              intent: 'preset-intent',
              filters: { color: 'red' },
              numResultsPerPage: 4,
              preFilterExpression,
              qsParam: { foo: 'bar' },
              guard: true,
              numResultsPerEvent: 6,
              numResultEvents: 1,
              pageContext: { pageType: 'pdp', itemId: 'sku-1' },
            }}>
            {children}
          </CioAsaProvider>
        ),
      });

      act(() => result.current.sendMessage('hello'));

      expect(getChatInsights).toHaveBeenCalledWith({
        shopperInput: 'hello',
        domain: 'chatbot',
        pageContext: { pageType: 'pdp', itemId: 'sku-1' },
        qsParam: { foo: 'bar', pre_filter_expression: preFilterExpression },
        guard: true,
        numResultsPerEvent: 6,
        numResultEvents: 1,
      });

      await waitFor(() => expect(result.current.isStreaming).toBe(false));
    });

    it('fails the turn when the request is rejected before any stream', async () => {
      const { client, getChatInsights, tracker } = createMockCioClient();
      getChatInsights.mockRejectedValueOnce(
        Object.assign(new Error('Invalid page_context'), { status: 400, errors: [] }),
      );
      const onResultLoadFinish = jest.fn();
      const { result } = renderHook(() => useAsaResults(), {
        wrapper: ({ children }) => (
          <CioAsaProvider
            cioClient={client}
            staticRequestConfigs={{ domain: 'chatbot' }}
            callbacks={{ onResultLoadFinish }}>
            {children}
          </CioAsaProvider>
        ),
      });

      act(() => result.current.sendMessage('hello'));
      await waitFor(() => expect(result.current.isStreaming).toBe(false));

      expect(result.current.messages[1].status).toBe('error');
      expect(onResultLoadFinish).not.toHaveBeenCalled();
      expect(tracker.trackAssistantResultLoadStarted).not.toHaveBeenCalled();
    });

    it('cancels the stream as soon as it arrives when the turn was aborted first', async () => {
      const { client, getChatInsights } = createMockCioClient();
      const pending = createPendingStream();
      let resolve!: (stream: ReadableStream<StreamEvent>) => void;
      getChatInsights.mockResolvedValueOnce(
        new Promise((r) => {
          resolve = r;
        }),
      );
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('hello'));
      act(() => result.current.abort());
      expect(result.current.isStreaming).toBe(false);

      await act(async () => resolve(pending.stream));

      expect(pending.cancel).toHaveBeenCalled();
      expect(result.current.messages).toHaveLength(1);
    });

    it('processes a full start -> item_results -> message stream', async () => {
      const events: StreamEvent[] = [
        { event: 'start', data: { thread_id: 'thread-1' } },
        {
          event: 'item_results',
          data: {
            title: 'Shoes',
            request: { type: 'search', params: { term: 'shoes' } },
            response: { results: [{ value: 'Sneaker' }] },
          },
        },
        { event: 'message', data: { text: 'Here are some shoes' } },
      ];
      const { client } = createMockCioClient({ events });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('shoes'));

      await waitFor(() => expect(result.current.isStreaming).toBe(false));

      const assistant = result.current.messages[1];
      expect(assistant.status).toBe('done');
      expect(assistant.text).toBe('Here are some shoes');
      expect(assistant.groups).toHaveLength(1);
      expect(assistant.groups![0].group).toMatchObject({ display_name: 'Shoes', value: 'shoes' });
      expect(assistant.groups![0].searchResults).toEqual([{ value: 'Sneaker' }]);
    });

    it('attaches a follow_up_refinement event to the assistant message', async () => {
      const events: StreamEvent[] = [
        { event: 'start', data: { thread_id: 'thread-1', result_id: 'ir-1' } },
        { event: 'item_results', data: { response: { results: [{ value: 'Sneaker' }] } } },
        {
          event: 'follow_up_refinement',
          data: {
            result_id: 'ir-1',
            thread_id: 'thread-1',
            question: 'Who are you shopping for?',
            options: ["Women's styles", "Men's styles"],
          },
        },
      ];
      const { client } = createMockCioClient({ events });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('shoes'));

      await waitFor(() => expect(result.current.isStreaming).toBe(false));

      const assistant = result.current.messages[1];
      expect(assistant.status).toBe('done');
      expect(assistant.refinement).toEqual({
        question: 'Who are you shopping for?',
        options: ["Women's styles", "Men's styles"],
      });
    });

    it('keeps only the last follow_up_refinement of a turn', async () => {
      const events: StreamEvent[] = [
        { event: 'follow_up_refinement', data: { question: 'First?', options: ['a'] } },
        { event: 'follow_up_refinement', data: { question: 'Second?', options: ['b'] } },
      ];
      const { client } = createMockCioClient({ events });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('shoes'));

      await waitFor(() => expect(result.current.isStreaming).toBe(false));
      expect(result.current.messages[1].refinement).toEqual({
        question: 'Second?',
        options: ['b'],
      });
    });

    it('surfaces the echoed search request on the group for URL building', async () => {
      const params = {
        num_results_per_page: 20,
        term: '',
        page: 1,
        sort_by: 'relevance',
        sort_order: 'descending',
        section: 'Products',
        pre_filter_expression: { name: 'Nutrition', value: 'Organic' },
      };
      const events: StreamEvent[] = [
        { event: 'start', data: { thread_id: 'thread-1' } },
        {
          event: 'item_results',
          data: {
            title: 'Organic Whole Milk',
            request: { type: 'search', ids: ['1', '2'], params },
            response: { result_id: 'sr-1', results: [{ value: 'Milk' }] },
          },
        },
      ];
      const { client } = createMockCioClient({ events });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('organic milk'));

      await waitFor(() => expect(result.current.isStreaming).toBe(false));

      const { group } = result.current.messages[1].groups![0];
      // The same flat shape `/v1/intent` sent, so hosts' `onViewMore` keeps working.
      expect(group.data?.request).toEqual({ ...params, ids: ['1', '2'] });
      expect(group.display_name).toBe('Organic Whole Milk');
      expect(group.value).toBe('Organic Whole Milk');
    });

    it('forwards `initialThreadId` on the first request', async () => {
      const { client, getChatInsights } = createMockCioClient({ events: [] });
      const { result } = renderHook(() => useAsaResults({ initialThreadId: 'thread-seed' }), {
        wrapper: ({ children }) => (
          <CioAsaProvider cioClient={client} staticRequestConfigs={{ domain: 'chatbot' }}>
            {children}
          </CioAsaProvider>
        ),
      });

      act(() => result.current.sendMessage('hello'));

      expect(getChatInsights).toHaveBeenCalledWith(
        chatRequest('hello', { threadId: 'thread-seed' }),
      );

      await waitFor(() => expect(result.current.isStreaming).toBe(false));
    });

    it('clearHistory drops the seeded thread id', async () => {
      const { client, getChatInsights } = createMockCioClient({ events: [] });
      const { result } = renderHook(() => useAsaResults({ initialThreadId: 'thread-seed' }), {
        wrapper: ({ children }) => (
          <CioAsaProvider cioClient={client} staticRequestConfigs={{ domain: 'chatbot' }}>
            {children}
          </CioAsaProvider>
        ),
      });

      act(() => result.current.sendMessage('first'));
      await waitFor(() => expect(result.current.isStreaming).toBe(false));

      act(() => result.current.clearHistory());

      act(() => result.current.sendMessage('second'));
      await waitFor(() => expect(result.current.isStreaming).toBe(false));

      expect(getChatInsights).toHaveBeenNthCalledWith(2, chatRequest('second'));
    });

    it('reuses the captured thread_id on the next message', async () => {
      const { client, getChatInsights } = createMockCioClient({
        events: [{ event: 'start', data: { thread_id: 'thread-xyz' } }],
      });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('first'));
      await waitFor(() => expect(result.current.isStreaming).toBe(false));

      act(() => result.current.sendMessage('second'));
      await waitFor(() => expect(result.current.isStreaming).toBe(false));

      expect(getChatInsights).toHaveBeenNthCalledWith(
        2,
        chatRequest('second', { threadId: 'thread-xyz' }),
      );
    });

    it('sends into a given threadId, starting from an empty screen', async () => {
      const { client, getChatInsights } = createMockCioClient({
        events: [{ event: 'start', data: { thread_id: 'thread-own' } }],
      });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('first'));
      await waitFor(() => expect(result.current.isStreaming).toBe(false));

      act(() =>
        result.current.sendMessage('from the page', 'external', { threadId: 'thread-ext' }),
      );

      await waitFor(() =>
        expect(getChatInsights).toHaveBeenNthCalledWith(
          2,
          chatRequest('from the page', { threadId: 'thread-ext' }),
        ),
      );
      expect(result.current.messages.filter((m) => m.role === 'user').map((m) => m.text)).toEqual([
        'from the page',
      ]);
      await waitFor(() => expect(result.current.isStreaming).toBe(false));
    });

    it('keeps the conversation when the given threadId is the current one', async () => {
      const { client, getChatInsights } = createMockCioClient({
        events: [{ event: 'start', data: { thread_id: 'thread-xyz' } }],
      });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('first'));
      await waitFor(() => expect(result.current.isStreaming).toBe(false));
      act(() => result.current.sendMessage('second', 'external', { threadId: 'thread-xyz' }));

      expect(getChatInsights).toHaveBeenNthCalledWith(
        2,
        chatRequest('second', { threadId: 'thread-xyz' }),
      );
      expect(result.current.messages.filter((m) => m.role === 'user')).toHaveLength(2);
      await waitFor(() => expect(result.current.isStreaming).toBe(false));
    });

    it('ignores a second send while a stream is already in flight', () => {
      const { stream } = createPendingStream();
      const { client, getChatInsights } = createMockCioClient({ stream });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('first'));
      act(() => result.current.sendMessage('second'));

      expect(getChatInsights).toHaveBeenCalledTimes(1);
      // Only the first user/assistant pair should exist, not four messages.
      expect(result.current.messages).toHaveLength(2);
    });

    describe('abort', () => {
      /**
       * A stream that yields `events` and then stays open, so a test can observe the
       * hook mid-flight the way a real SSE connection would be when a user cancels.
       */
      function createHangingStream(events: StreamEvent[]) {
        const cancel = jest.fn(() => Promise.resolve());
        let index = 0;
        const stream = {
          getReader() {
            return {
              read: () => {
                if (index < events.length) {
                  const value = events[index];
                  index += 1;
                  return Promise.resolve({ done: false, value });
                }
                return new Promise<never>(() => {});
              },
              cancel,
              releaseLock: () => {},
            };
          },
        } as unknown as ReadableStream<StreamEvent>;
        return { stream, cancel };
      }

      async function renderMidStream() {
        const { stream, cancel } = createHangingStream([
          { event: 'start', data: { thread_id: 'thread-abc', result_id: 'intent-1' } },
          { event: 'message', data: { text: 'Partial ans' } },
        ]);
        const { client, tracker } = createMockCioClient({ stream });
        const view = renderUseAsaResults(client);

        act(() => view.result.current.sendMessage('hello'));
        await waitFor(() => expect(view.result.current.messages[1].text).toBe('Partial ans'));
        expect(view.result.current.isStreaming).toBe(true);

        return { ...view, cancel, tracker };
      }

      it('cancels the in-flight reader and clears the streaming flag', async () => {
        const { result, cancel } = await renderMidStream();

        act(() => result.current.abort());

        expect(cancel).toHaveBeenCalled();
        expect(result.current.isStreaming).toBe(false);
      });

      it('keeps the conversation and settles the partial reply instead of dropping it', async () => {
        const { result } = await renderMidStream();

        act(() => result.current.abort());

        expect(result.current.messages).toHaveLength(2);
        expect(result.current.messages[0]).toMatchObject({ role: 'user', text: 'hello' });
        expect(result.current.messages[1]).toMatchObject({
          role: 'assistant',
          text: 'Partial ans',
          status: 'done',
        });
      });

      it('drops a reply that streamed nothing, keeping the user message', async () => {
        const { stream } = createHangingStream([]);
        const { client } = createMockCioClient({ stream });
        const { result } = renderUseAsaResults(client);

        act(() => result.current.sendMessage('hello'));
        await waitFor(() => expect(result.current.messages).toHaveLength(2));

        act(() => result.current.abort());

        // An empty assistant bubble would read as a rendering glitch, not a cancellation.
        expect(result.current.messages).toHaveLength(1);
        expect(result.current.messages[0]).toMatchObject({ role: 'user', text: 'hello' });
      });

      it('keeps a reply that had streamed product groups but no text', async () => {
        const { stream } = createHangingStream([
          {
            event: 'item_results',
            data: {
              response: { result_id: 'res-1', results: [{ value: 'A', data: { id: '1' } }] },
            },
          },
        ]);
        const { client } = createMockCioClient({ stream });
        const { result } = renderUseAsaResults(client);

        act(() => result.current.sendMessage('hello'));
        await waitFor(() => expect(result.current.messages[1].groups).toHaveLength(1));

        act(() => result.current.abort());

        expect(result.current.messages).toHaveLength(2);
        expect(result.current.messages[1]).toMatchObject({ status: 'done', text: '' });
        expect(result.current.messages[1].groups).toHaveLength(1);
      });

      it('keeps a reply whose only content is a follow-up refinement', async () => {
        const { stream } = createHangingStream([
          {
            event: 'follow_up_refinement',
            data: { question: 'Who are you shopping for?', options: ['Women', 'Men'] },
          },
        ] as StreamEvent[]);
        const { client } = createMockCioClient({ stream });
        const { result } = renderUseAsaResults(client);

        act(() => result.current.sendMessage('shoes'));
        await waitFor(() => expect(result.current.messages[1].refinement).toBeDefined());

        act(() => result.current.abort());

        // The narrowing question is content — dropping it would lose the agent's follow-up.
        expect(result.current.messages).toHaveLength(2);
        expect(result.current.messages[1]).toMatchObject({ status: 'done', text: '' });
        expect(result.current.messages[1].refinement).toEqual({
          question: 'Who are you shopping for?',
          options: ['Women', 'Men'],
        });
      });

      it('does not report the load as finished, because it never was', async () => {
        const { result, tracker } = await renderMidStream();

        act(() => result.current.abort());

        expect(tracker.trackAssistantResultLoadStarted).toHaveBeenCalled();
        expect(tracker.trackAssistantResultLoadFinished).not.toHaveBeenCalled();
      });

      it('keeps the thread, so the next message continues the same conversation', async () => {
        const { result } = await renderMidStream();

        act(() => result.current.abort());
        act(() => result.current.sendMessage('second'));

        await waitFor(() => expect(result.current.messages).toHaveLength(4));
        expect(result.current.messages[3]).toMatchObject({ role: 'assistant' });
      });

      it('is a no-op when nothing is in flight', () => {
        const { client } = createMockCioClient({ events: [] });
        const { result } = renderUseAsaResults(client);

        expect(() => act(() => result.current.abort())).not.toThrow();
        expect(result.current.messages).toHaveLength(0);
        expect(result.current.isStreaming).toBe(false);
      });
    });

    it('sets an error state on a server_error event', async () => {
      const { client } = createMockCioClient({
        events: [{ event: 'server_error', data: {} }],
      });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('boom'));
      await waitFor(() => expect(result.current.isStreaming).toBe(false));

      const assistant = result.current.messages[1];
      expect(assistant.status).toBe('error');
      expect(assistant.text).toBe('');
    });

    it('sets an error state when the stream throws', async () => {
      const { client } = createMockCioClient({ error: true });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('boom'));
      await waitFor(() => expect(result.current.isStreaming).toBe(false));

      expect(result.current.messages[1].status).toBe('error');
    });
  });

  describe('tracking', () => {
    it('fires trackAssistantSubmit on send with the trimmed intent and the `input` source', () => {
      const { client, tracker } = createMockCioClient({ events: [] });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('  shoes  '));

      expect(tracker.trackAssistantSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ intent: 'shoes', source: 'input' }),
      );
    });

    it('fires trackAssistantSubmit with the `suggestion` source for suggestion chips', () => {
      const { client, tracker } = createMockCioClient({ events: [] });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('shoes', 'suggestion'));

      expect(tracker.trackAssistantSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ intent: 'shoes', source: 'suggestion' }),
      );
    });

    it('fires trackAssistantSubmit with the `follow_up` source for refinement chips', () => {
      const { client, tracker } = createMockCioClient({ events: [] });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage("Men's styles", 'refinement'));

      expect(tracker.trackAssistantSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ intent: "Men's styles", source: 'follow_up' }),
      );
    });

    it('fires load-start once and load-finish with the group count', async () => {
      const events: StreamEvent[] = [
        { event: 'start', data: { thread_id: 'thread-1', result_id: 'ir-1' } },
        {
          event: 'item_results',
          data: {
            result_id: 'ir-1',
            title: 'Shoes',
            response: { result_id: 'sr-1', results: [{ value: 'Sneaker' }] },
          },
        },
        { event: 'message', data: { text: 'Here are some shoes' } },
      ];
      const { client, tracker } = createMockCioClient({ events });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('shoes'));
      await waitFor(() => expect(result.current.isStreaming).toBe(false));

      expect(tracker.trackAssistantResultLoadStarted).toHaveBeenCalledTimes(1);
      expect(tracker.trackAssistantResultLoadStarted).toHaveBeenCalledWith(
        expect.objectContaining({ intent: 'shoes', intentResultId: 'ir-1' }),
      );
      expect(tracker.trackAssistantResultLoadFinished).toHaveBeenCalledWith(
        expect.objectContaining({ intent: 'shoes', searchResultCount: 1, intentResultId: 'ir-1' }),
      );
    });

    it('invokes the onAssistantSubmit callback with the submit source', () => {
      const { client } = createMockCioClient({ events: [] });
      const onAssistantSubmit = jest.fn();
      const { result } = renderHook(() => useAsaResults(), {
        wrapper: ({ children }) => (
          <CioAsaProvider
            cioClient={client}
            staticRequestConfigs={{ domain: 'chatbot' }}
            callbacks={{ onAssistantSubmit }}>
            {children}
          </CioAsaProvider>
        ),
      });

      act(() => result.current.sendMessage('shoes', 'suggestion'));

      expect(onAssistantSubmit).toHaveBeenCalledWith({ intent: 'shoes', source: 'suggestion' });
    });

    it('reports refinement chip clicks with the `refinement` source', () => {
      const { client } = createMockCioClient({ events: [] });
      const onAssistantSubmit = jest.fn();
      const { result } = renderHook(() => useAsaResults(), {
        wrapper: ({ children }) => (
          <CioAsaProvider
            cioClient={client}
            staticRequestConfigs={{ domain: 'chatbot' }}
            callbacks={{ onAssistantSubmit }}>
            {children}
          </CioAsaProvider>
        ),
      });

      act(() => result.current.sendMessage("Men's styles", 'refinement'));

      expect(onAssistantSubmit).toHaveBeenCalledWith({
        intent: "Men's styles",
        source: 'refinement',
      });
    });
  });

  describe('clearHistory', () => {
    it('resets messages and streaming state', async () => {
      const { client } = createMockCioClient({
        events: [{ event: 'message', data: { text: 'hi' } }],
      });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('hello'));
      await waitFor(() => expect(result.current.isStreaming).toBe(false));
      expect(result.current.messages.length).toBeGreaterThan(0);

      act(() => result.current.clearHistory());
      expect(result.current.messages).toHaveLength(0);
      expect(result.current.isStreaming).toBe(false);
    });

    it('cancels the in-flight reader when cleared mid-stream', async () => {
      const { stream, cancel } = createPendingStream();
      const { client } = createMockCioClient({ stream });
      const { result } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('hello'));
      expect(result.current.isStreaming).toBe(true);

      act(() => result.current.clearHistory());

      await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
      expect(result.current.messages).toHaveLength(0);
      expect(result.current.isStreaming).toBe(false);
    });
  });

  describe('cleanup', () => {
    it('cancels the in-flight reader on unmount', async () => {
      const { stream, cancel } = createPendingStream();
      const { client } = createMockCioClient({ stream });
      const { result, unmount } = renderUseAsaResults(client);

      act(() => result.current.sendMessage('hello'));
      expect(result.current.isStreaming).toBe(true);

      unmount();

      // The request is still in flight, so the stream is dropped as soon as it arrives.
      await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    });
  });

  it("sends its agent requests with the library tag on the host's own client", () => {
    const urls: string[] = [];
    const hostClient = new ConstructorIOClient({
      apiKey: DEMO_API_KEY,
      version: 'ciojs-client-host',
      fetch: jest.fn((url: string) => {
        urls.push(url);
        return new Promise<never>(() => {});
      }) as unknown as typeof fetch,
    });
    const { result } = renderUseAsaResults(hostClient);

    act(() => result.current.sendMessage('hello'));

    expect(new URL(urls[0]).searchParams.get('c')).toBe(LIBRARY_TAG);
  });
});
