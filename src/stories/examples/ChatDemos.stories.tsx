import React from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import Chat from '../../components/Chat/Chat';
import CioAsaProvider from '../../components/CioAsaProvider/CioAsaProvider';
import createMockAgentClient from './mockAgentClient';
import { functionArgTypes } from '../fixtures';

const mockClient = createMockAgentClient();
const failingClient = createMockAgentClient({
  script: () => [
    { event: 'start', data: { thread_id: 'story-thread' } },
    { event: 'server_error', data: {} },
  ],
});

/** Chat demos that replay a scripted answer, so they need no network. */
const meta = {
  title: 'Examples/Chat Demos',
  component: Chat,
  parameters: {
    a11y: { test: 'error' },
    layout: 'centered',
  },
  argTypes: functionArgTypes,
  decorators: [
    (Story, { parameters }) => (
      <CioAsaProvider
        cioClient={parameters.agentClient ?? mockClient}
        staticRequestConfigs={{ domain: 'story' }}>
        <div style={{ width: '504px', height: '700px', borderRadius: '12px', overflow: 'hidden' }}>
          <Story />
        </div>
      </CioAsaProvider>
    ),
  ],
  tags: ['!dev'],
} satisfies Meta<typeof Chat>;

export default meta;
type Story = StoryObj<typeof meta>;

export const OpeningWithAPrompt: Story = {
  name: 'Opening with a Prompt',
  args: { initialPrompt: 'Show me running shoes', aspectRatio: '3:4', currency: '$' },
};

export const ErrorReply: Story = {
  args: { initialPrompt: 'Where is my order?' },
  parameters: { agentClient: failingClient },
};

const customStyles = `
.my-store-chat { background: #fdf6ee; }
.my-store-chat .cio-asa-user-message__bubble { background: #7a3e1d; border-radius: 16px 4px 16px 16px; }
.my-store-chat .cio-asa-follow-up-refinement__chip { border: 1px solid #7a3e1d; border-radius: 999px; color: #7a3e1d; }
`;

export const CustomStyles: Story = {
  args: {
    className: 'my-store-chat',
    initialPrompt: 'Show me running shoes',
    aspectRatio: '3:4',
    currency: '$',
  },
  decorators: [
    (Story) => (
      <>
        <style>{customStyles}</style>
        <Story />
      </>
    ),
  ],
};
