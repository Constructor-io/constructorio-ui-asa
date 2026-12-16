import type { SetStateAction } from 'react';
import { readAgentStream, AgentStreamCallbacks } from '../../src/hooks/agentStream';
import {
  createErroringStream,
  createEventStream,
  StreamEvent,
} from '../local_examples/mockCioClient';
import type { ChatMessage } from '../../src/types';

function harness() {
  let messages: ChatMessage[] = [
    { id: 'a1', role: 'assistant', text: '', groups: [], status: 'loading' },
  ];
  const setMessages = (update: SetStateAction<ChatMessage[]>) => {
    messages = typeof update === 'function' ? update(messages) : update;
  };
  const callbacks: jest.Mocked<AgentStreamCallbacks> = {
    onStart: jest.fn(),
    onLoadStart: jest.fn(),
    onFinish: jest.fn(),
  };
  return { assistant: () => messages[0], setMessages, callbacks };
}

const message = (text: string): StreamEvent => ({ event: 'message', data: { text } });

describe('readAgentStream', () => {
  it('passes the route of a routed answer to onFinish', async () => {
    const { setMessages, callbacks } = harness();
    const stream = createEventStream([
      { event: 'message', data: { text: 'Contact us', route: 'customer_support' } },
    ]);

    await readAgentStream(Promise.resolve(stream), 'a1', setMessages, callbacks).done;

    expect(callbacks.onFinish).toHaveBeenCalledWith({
      searchResultCount: 0,
      route: 'customer_support',
    });
  });

  it('reports start, first content and a normal finish', async () => {
    const { assistant, setMessages, callbacks } = harness();
    const stream = createEventStream([
      { event: 'start', data: { thread_id: 't1', result_id: 'ir1' } },
      {
        event: 'item_results',
        data: {
          result_id: 'ir1',
          title: 'Shoes',
          request: { type: 'search', params: { term: 'shoes' } },
          response: { results: [{ id: 1 }] },
        },
      },
      message('Hi'),
      { event: 'end', data: { result_id: 'ir1' } },
    ]);

    await readAgentStream(Promise.resolve(stream), 'a1', setMessages, callbacks).done;

    expect(callbacks.onStart).toHaveBeenCalledWith('t1');
    expect(callbacks.onLoadStart).toHaveBeenCalledTimes(1);
    expect(callbacks.onLoadStart).toHaveBeenCalledWith('ir1');
    expect(callbacks.onFinish).toHaveBeenCalledWith({
      searchResultCount: 1,
      intentResultId: 'ir1',
    });
    expect(assistant()).toMatchObject({
      status: 'done',
      text: 'Hi',
      threadId: 't1',
      intentResultId: 'ir1',
    });
    expect(assistant().groups?.[0].group).toMatchObject({ display_name: 'Shoes' });
  });

  it('ignores keep-alive and quiz events', async () => {
    const { assistant, setMessages, callbacks } = harness();
    const stream = createEventStream([
      { event: 'ping', data: {} },
      { event: 'clarification_quiz', data: { result_id: 'ir1', thread_id: 't1' } },
      message('Hi'),
      { event: 'end', data: { result_id: 'ir1' } },
    ]);

    await readAgentStream(Promise.resolve(stream), 'a1', setMessages, callbacks).done;

    expect(assistant()).toMatchObject({ status: 'done', text: 'Hi' });
  });

  it('marks the answer failed on a server error and stops reading', async () => {
    const { assistant, setMessages, callbacks } = harness();
    const stream = createEventStream([{ event: 'server_error', data: {} }, message('late')]);

    await readAgentStream(Promise.resolve(stream), 'a1', setMessages, callbacks).done;

    expect(assistant().status).toBe('error');
    expect(assistant().text).toBe('');
    expect(callbacks.onFinish).not.toHaveBeenCalled();
  });

  it('marks the answer failed when the stream throws', async () => {
    const { assistant, setMessages, callbacks } = harness();

    await readAgentStream(Promise.resolve(createErroringStream()), 'a1', setMessages, callbacks)
      .done;

    expect(assistant().status).toBe('error');
    expect(callbacks.onFinish).not.toHaveBeenCalled();
  });

  it('leaves the answer untouched once cancelled', async () => {
    const { assistant, setMessages, callbacks } = harness();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const stream = new ReadableStream<StreamEvent>({
      async pull(controller) {
        await gate;
        controller.enqueue(message('late'));
        controller.close();
      },
    });

    const handle = readAgentStream(Promise.resolve(stream), 'a1', setMessages, callbacks);
    handle.cancel();
    release();
    await handle.done;

    expect(assistant().status).toBe('loading');
    expect(callbacks.onFinish).not.toHaveBeenCalled();
  });
});
