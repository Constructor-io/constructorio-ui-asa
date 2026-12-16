import type ConstructorIOClient from '@constructor-io/constructorio-client-javascript';

// Shapes mirror the live `POST /v1/agent_insights/chat` stream events (`{ event, data }`).
// `result_id` on every event is the turn's id; a pod's own id is `response.result_id`.
export type StreamEvent =
  | {
      event: 'start';
      data: {
        result_id?: string;
        thread_id?: string;
        request?: { mode?: string; page_context?: Record<string, unknown> };
      };
    }
  | {
      event: 'item_results';
      data: {
        result_id?: string;
        thread_id?: string;
        title?: string;
        text?: string;
        /** The CIO request the backend used to fetch this pod's results. */
        request?: { type?: string; ids?: string[]; params?: Record<string, unknown> };
        response: {
          result_id?: string;
          results: unknown[];
          facets?: Record<string, unknown>[];
        };
      };
    }
  | { event: 'message'; data: { result_id?: string; text: string; route?: string } }
  | {
      event: 'follow_up_refinement';
      data: {
        result_id?: string;
        thread_id?: string;
        question: string;
        options: string[];
      };
    }
  | { event: 'server_error'; data?: Record<string, unknown> }
  | { event: 'end' | 'ping' | 'clarification_quiz'; data?: Record<string, unknown> };

export type MockTracker = {
  trackAgentButtonClick: jest.Mock;
  trackAssistantSubmit: jest.Mock;
  trackAssistantResultLoadStarted: jest.Mock;
  trackAssistantResultLoadFinished: jest.Mock;
  trackAssistantResultClick: jest.Mock;
  trackAssistantResultView: jest.Mock;
  trackAssistantSearchSubmit: jest.Mock;
};

export function createMockTracker(): MockTracker {
  return {
    trackAgentButtonClick: jest.fn(),
    trackAssistantSubmit: jest.fn(),
    trackAssistantResultLoadStarted: jest.fn(),
    trackAssistantResultLoadFinished: jest.fn(),
    trackAssistantResultClick: jest.fn(),
    trackAssistantResultView: jest.fn(),
    trackAssistantSearchSubmit: jest.fn(),
  };
}

/**
 * Builds a ReadableStream that yields the provided events one-by-one, matching
 * the shape consumed by useAsaResults (`reader.read()` resolves `{ done, value }`
 * where `value` is `{ event, data }`).
 */
export function createEventStream(events: StreamEvent[]): ReadableStream<StreamEvent> {
  let index = 0;
  return new ReadableStream<StreamEvent>({
    pull(controller) {
      if (index < events.length) {
        controller.enqueue(events[index]);
        index += 1;
      } else {
        controller.close();
      }
    },
  });
}

/**
 * Builds a stream that errors when read — used to exercise the catch/handleStreamError path.
 * A real errored stream, so that `cancel()` rejects with the stored error the way it does in a
 * browser: the consumer has to swallow that rejection.
 */
export function createErroringStream(): ReadableStream<StreamEvent> {
  return new ReadableStream<StreamEvent>({
    pull() {
      throw new Error('stream boom');
    },
  });
}

/**
 * Builds a stream whose read() never resolves, so the consumer stays mid-flight
 * until it cancels. The returned `cancel` mock lets tests assert cancellation.
 */
export function createPendingStream(): {
  stream: ReadableStream<StreamEvent>;
  cancel: jest.Mock;
} {
  const cancel = jest.fn(() => Promise.resolve());
  const stream = {
    getReader() {
      return {
        read: () => new Promise<never>(() => {}),
        cancel,
        releaseLock: () => {},
      };
    },
  } as unknown as ReadableStream<StreamEvent>;

  return { stream, cancel };
}

/** A stream fed by hand: `push` queues an event, `end` closes it. */
export function createControllableStream() {
  const queue: StreamEvent[] = [];
  let ended = false;
  let cancelled = false;
  const waiting: Array<() => void> = [];
  const notify = () => waiting.splice(0).forEach((wake) => wake());
  const next = (): Promise<void> =>
    new Promise((resolve) => {
      waiting.push(resolve);
    });
  const stream = {
    getReader() {
      return {
        read: async () => {
          while (queue.length === 0 && !ended) {
            // eslint-disable-next-line no-await-in-loop
            await next();
          }
          if (queue.length > 0) return { done: false, value: queue.shift()! };
          return { done: true, value: undefined };
        },
        cancel: () => {
          cancelled = true;
          return Promise.resolve();
        },
        releaseLock: () => {},
      };
    },
  } as unknown as ReadableStream<StreamEvent>;
  return {
    stream,
    cancelled: () => cancelled,
    push(event: StreamEvent) {
      queue.push(event);
      notify();
    },
    end() {
      ended = true;
      notify();
    },
  };
}

export interface MockCioClientOptions {
  /** Events the agent stream should yield for every sendMessage call. */
  events?: StreamEvent[];
  /** When true, the stream throws on read. */
  error?: boolean;
  /** When set, the agent stream returns this stream instead of one built from `events`. */
  stream?: ReadableStream<StreamEvent>;
}

/** The chat request every turn sends when `staticRequestConfigs` is just `{ domain: 'chatbot' }`. */
export const chatRequest = (shopperInput: string, extra: Record<string, unknown> = {}) => ({
  shopperInput,
  domain: 'chatbot',
  pageContext: { pageType: 'home' },
  ...extra,
});

/**
 * Returns a minimal object satisfying the parts of ConstructorIOClient that
 * useAsaResults touches: `agent.getChatInsights`, which resolves to the stream. The returned
 * jest mock is exposed as `getChatInsights` for assertions.
 */
export function createMockCioClient({
  events = [],
  error = false,
  stream,
}: MockCioClientOptions = {}) {
  const getChatInsights = jest.fn(
    (): Promise<ReadableStream<StreamEvent>> =>
      Promise.resolve(stream ?? (error ? createErroringStream() : createEventStream(events))),
  );

  const tracker = createMockTracker();

  const client = {
    agent: { getChatInsights },
    tracker,
  } as unknown as ConstructorIOClient;

  return { client, getChatInsights, tracker };
}
