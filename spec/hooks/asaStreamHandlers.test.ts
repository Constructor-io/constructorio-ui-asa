import {
  handleSearchResult,
  handleMessage,
  handleFollowUpRefinement,
  handleServerError,
  handleStreamEnd,
  handleStreamError,
} from '../../src/hooks/asaStreamHandlers';
import { ChatMessage } from '../../src/types';

const ASSISTANT_ID = 'msg-1';

const baseMessage: ChatMessage = {
  id: ASSISTANT_ID,
  role: 'assistant',
  text: '',
  groups: [],
  status: 'loading',
};

/**
 * Runs the setMessages updater produced by a handler against a starting list
 * and returns the resulting assistant message.
 */
function applyUpdater(
  setMessages: jest.Mock,
  start: ChatMessage[] = [{ ...baseMessage }],
): ChatMessage {
  const updater = setMessages.mock.calls[setMessages.mock.calls.length - 1][0];
  const next: ChatMessage[] = updater(start);
  return next.find((m) => m.id === ASSISTANT_ID)!;
}

describe('asaStreamHandlers', () => {
  describe('handleFollowUpRefinement', () => {
    it('stores the question and options on the assistant message', () => {
      const setMessages = jest.fn();
      const data = {
        result_id: 'ir-1',
        thread_id: 't-1',
        question: 'Who are you shopping for?',
        options: ["Women's styles", "Men's styles"],
      };

      handleFollowUpRefinement(data, ASSISTANT_ID, setMessages);

      const msg = applyUpdater(setMessages);
      expect(msg.status).toBe('streaming');
      expect(msg.refinement).toEqual({
        question: 'Who are you shopping for?',
        options: ["Women's styles", "Men's styles"],
      });
    });

    it('replaces an earlier refinement in the same turn (last wins)', () => {
      const setMessages = jest.fn();
      const existing: ChatMessage = {
        ...baseMessage,
        refinement: { question: 'Old?', options: ['a'] },
      };

      handleFollowUpRefinement({ question: 'New?', options: ['b'] }, ASSISTANT_ID, setMessages);

      const msg = applyUpdater(setMessages, [existing]);
      expect(msg.refinement).toEqual({ question: 'New?', options: ['b'] });
    });

    it('drops non-string and empty options', () => {
      const setMessages = jest.fn();
      handleFollowUpRefinement(
        { question: 'Q?', options: ['ok', '', 3, null, '  '] },
        ASSISTANT_ID,
        setMessages,
      );
      expect(applyUpdater(setMessages).refinement?.options).toEqual(['ok']);
    });

    it('ignores events without a question or without any options', () => {
      const setMessages = jest.fn();
      handleFollowUpRefinement({ options: ['a'] }, ASSISTANT_ID, setMessages);
      handleFollowUpRefinement({ question: 'Q?', options: [] }, ASSISTANT_ID, setMessages);
      handleFollowUpRefinement({ question: 'Q?' }, ASSISTANT_ID, setMessages);
      handleFollowUpRefinement({ question: '   ', options: ['a'] }, ASSISTANT_ID, setMessages);
      handleFollowUpRefinement(undefined, ASSISTANT_ID, setMessages);
      expect(setMessages).not.toHaveBeenCalled();
    });
  });

  describe('handleSearchResult', () => {
    it('appends a pod named by its title, with its results', () => {
      const setMessages = jest.fn();
      const data = {
        title: 'Shoes',
        request: { type: 'search', params: { term: 'shoes' } },
        response: { results: [{ value: 'a' }, { value: 'b' }] },
      };

      handleSearchResult(data, ASSISTANT_ID, setMessages);

      const msg = applyUpdater(setMessages);
      expect(msg.status).toBe('streaming');
      expect(msg.groups).toHaveLength(1);
      expect(msg.groups![0]).toMatchObject({
        group: { display_name: 'Shoes', value: 'shoes' },
        searchResults: [{ value: 'a' }, { value: 'b' }],
      });
    });

    it('uses the title as the value when the request has no term', () => {
      const setMessages = jest.fn();
      handleSearchResult(
        { title: 'Recipes', response: { results: [{ value: 'x' }] } },
        ASSISTANT_ID,
        setMessages,
      );
      const msg = applyUpdater(setMessages);
      expect(msg.groups![0].group).toEqual({ display_name: 'Recipes', value: 'Recipes' });
    });

    it('falls back to wrapping the raw data when no results array is present', () => {
      const setMessages = jest.fn();
      const data = { title: 'T', foo: 'bar' };
      handleSearchResult(data, ASSISTANT_ID, setMessages);
      const msg = applyUpdater(setMessages);
      expect(msg.groups![0].searchResults).toEqual([data]);
      expect(msg.groups![0].group).toEqual({ display_name: 'T', value: 'T' });
    });

    it('appends to existing groups without clobbering them', () => {
      const setMessages = jest.fn();
      const existing: ChatMessage = {
        ...baseMessage,
        groups: [{ group: { display_name: 'first' }, searchResults: [] }],
      };
      handleSearchResult(
        { title: 'second', response: { results: [{ v: 1 }] } },
        ASSISTANT_ID,
        setMessages,
      );
      const msg = applyUpdater(setMessages, [existing]);
      expect(msg.groups).toHaveLength(2);
      expect(msg.groups![1].searchResults).toEqual([{ v: 1 }]);
    });

    it('derives an empty group when there is no title', () => {
      const setMessages = jest.fn();
      handleSearchResult({}, ASSISTANT_ID, setMessages);
      const msg = applyUpdater(setMessages);
      expect(msg.groups![0].group).toEqual({ display_name: '', value: '' });
    });

    it('takes the pod id from the response and the turn id from the event', () => {
      const setMessages = jest.fn();
      const data = {
        result_id: 'ir-7',
        title: 'Shoes',
        response: { result_id: 'sr-42', results: [{ value: 'a' }] },
      };
      handleSearchResult(data, ASSISTANT_ID, setMessages);
      const msg = applyUpdater(setMessages);
      expect(msg.groups![0].searchResultId).toBe('sr-42');
      expect(msg.groups![0].intentResultId).toBe('ir-7');
    });

    it('omits the id fields when the event does not carry them', () => {
      const setMessages = jest.fn();
      handleSearchResult(
        { title: 'Shoes', response: { results: [{ value: 'a' }] } },
        ASSISTANT_ID,
        setMessages,
      );
      const msg = applyUpdater(setMessages);
      expect(msg.groups![0]).not.toHaveProperty('searchResultId');
      expect(msg.groups![0]).not.toHaveProperty('intentResultId');
    });

    it('rebuilds the flat request, ids included, for onViewMore', () => {
      const setMessages = jest.fn();
      const data = {
        title: 'Organic Whole Milk',
        request: {
          type: 'search',
          ids: ['1', '2'],
          params: {
            num_results_per_page: 20,
            term: '',
            page: 1,
            sort_by: 'relevance',
            sort_order: 'descending',
            section: 'Products',
            pre_filter_expression: { name: 'Nutrition', value: 'Organic' },
          },
        },
        response: { results: [{ value: 'a' }] },
      };

      handleSearchResult(data, ASSISTANT_ID, setMessages);
      const msg = applyUpdater(setMessages);
      expect(msg.groups![0].group).toEqual({
        display_name: 'Organic Whole Milk',
        value: 'Organic Whole Milk',
        data: {
          request: {
            num_results_per_page: 20,
            ids: ['1', '2'],
            term: '',
            page: 1,
            sort_by: 'relevance',
            sort_order: 'descending',
            section: 'Products',
            pre_filter_expression: { name: 'Nutrition', value: 'Organic' },
          },
        },
      });
    });

    it('preserves the browse filter and filters that distinguish a category pod', () => {
      const setMessages = jest.fn();
      // Category pods carry an empty `term` and browse on a facet instead, so `request` is the
      // only way to tell them apart from a keyword pod and route to a category page.
      const params = {
        term: '',
        browse_filter_name: 'group_id',
        browse_filter_value: 'cat100260235',
        filters: {
          features: ['blackout'],
          intended_room: ['bedroom'],
        },
        filter_match_types: { features: 'any', intended_room: 'any' },
        sort_by: 'relevance',
        section: 'Products',
      };
      const data = {
        title: 'Budget-Friendly Blackout Panels',
        request: { type: 'browse', params },
        response: { results: [{ value: 'a' }] },
      };

      handleSearchResult(data, ASSISTANT_ID, setMessages);
      const { group } = applyUpdater(setMessages).groups![0];
      expect(group.data?.request).toEqual(params);
      // Pods in one response can share a category and differ only by these filters, so they
      // must survive or every "view more" for the category resolves to the same page.
      expect(group.data?.request?.filters).toEqual(params.filters);
      // value is the heading, not a usable query.
      expect(group.value).toBe('Budget-Friendly Blackout Panels');
    });

    it('strips internal A/B config from the request but keeps everything else', () => {
      const setMessages = jest.fn();
      const params = {
        term: 'running shoes',
        sort_by: 'relevance',
        some_future_backend_field: 'kept',
        features: { query_items: true, personalization: true },
        feature_variants: { query_items: 'query_items_ctr_and_l2r' },
      };
      const data = { request: { type: 'search', params }, response: { results: [{ value: 'a' }] } };

      handleSearchResult(data, ASSISTANT_ID, setMessages);
      const { group } = applyUpdater(setMessages).groups![0];
      expect(group.data?.request).toEqual({
        term: 'running shoes',
        sort_by: 'relevance',
        // Unrecognized fields still pass through, so the backend can add without a release.
        some_future_backend_field: 'kept',
      });
      // The event payload itself is left untouched.
      expect(params.features).toEqual({ query_items: true, personalization: true });
    });

    it('omits request when the event does not carry it', () => {
      const setMessages = jest.fn();
      handleSearchResult(
        { title: 'Shoes', response: { results: [{ value: 'a' }] } },
        ASSISTANT_ID,
        setMessages,
      );
      const { group } = applyUpdater(setMessages).groups![0];
      expect(group).not.toHaveProperty('data');
    });
  });

  describe('handleMessage', () => {
    it('joins message events with a newline', () => {
      const setMessages = jest.fn();
      handleMessage({ text: '| a | b |' }, ASSISTANT_ID, setMessages);
      const msg = applyUpdater(setMessages, [{ ...baseMessage, text: 'Compare:' }]);
      expect(msg.text).toBe('Compare:\n| a | b |');
      expect(msg.status).toBe('streaming');
    });

    it('starts without a newline when there is no text yet', () => {
      const setMessages = jest.fn();
      handleMessage({ text: 'Hello' }, ASSISTANT_ID, setMessages);
      const msg = applyUpdater(setMessages, [{ ...baseMessage, text: '' }]);
      expect(msg.text).toBe('Hello');
    });

    it('keeps the route of a routed message', () => {
      const setMessages = jest.fn();
      handleMessage({ text: 'Contact us', route: 'customer_support' }, ASSISTANT_ID, setMessages);
      const msg = applyUpdater(setMessages, [baseMessage]);
      expect(msg.route).toBe('customer_support');
    });

    it('handles missing text data as empty string', () => {
      const setMessages = jest.fn();
      handleMessage({}, ASSISTANT_ID, setMessages);
      const msg = applyUpdater(setMessages, [{ ...baseMessage, text: 'keep' }]);
      expect(msg.text).toBe('keep');
    });
  });

  describe('handleServerError', () => {
    it('keeps existing text and sets error status', () => {
      const setMessages = jest.fn();
      handleServerError(ASSISTANT_ID, setMessages);
      const msg = applyUpdater(setMessages, [{ ...baseMessage, text: 'partial' }]);
      expect(msg.text).toBe('partial');
      expect(msg.status).toBe('error');
    });
  });

  describe('handleStreamEnd', () => {
    it('marks the message as done', () => {
      const setMessages = jest.fn();
      handleStreamEnd(ASSISTANT_ID, setMessages);
      const msg = applyUpdater(setMessages, [{ ...baseMessage, status: 'streaming' }]);
      expect(msg.status).toBe('done');
    });
  });

  describe('handleStreamError', () => {
    it('keeps partial text but sets error status', () => {
      const setMessages = jest.fn();
      handleStreamError(ASSISTANT_ID, setMessages);
      const msg = applyUpdater(setMessages, [{ ...baseMessage, text: 'partial answer' }]);
      expect(msg.text).toBe('partial answer');
      expect(msg.status).toBe('error');
    });

    it('leaves text empty when there is no partial text', () => {
      const setMessages = jest.fn();
      handleStreamError(ASSISTANT_ID, setMessages);
      const msg = applyUpdater(setMessages, [{ ...baseMessage, text: '' }]);
      expect(msg.text).toBe('');
    });
  });
});
