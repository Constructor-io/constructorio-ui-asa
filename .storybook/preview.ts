import type { Preview } from "@storybook/react";
import StorybookAutodocs from './StorybookAutodocs';
import './storybook-styles.css';

const preview: Preview = {
  parameters: {
    a11y: {
      // Report-only by default; stories opt into blocking with `test: 'error'`.
      test: 'todo',
      options: {
        runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
        rules: {
          // Colors come from the design system.
          'color-contrast': { enabled: false },
          'target-size': { enabled: true },
          'aria-dialog-name': { enabled: true },
          'aria-allowed-role': { enabled: true },
          'presentation-role-conflict': { enabled: true },
          'focus-order-semantics': { enabled: true },
          tabindex: { enabled: true },
        },
      },
    },
    actions: { argTypesRegex: "^on[A-Z].*" },
    controls: {
      matchers: {
        color: /(background|color)$/i,
        date: /Date$/,
      },
    },
    docs: {
      page: StorybookAutodocs,
    },
    options: {
      storySort: {
        order: [
          'Introduction',
          'Guides',
          [
            'Integration Guide',
            'Product Results',
            'Chat Features',
            'Checkout',
            'Callbacks & Tracking',
            'Customization',
            'Conversations',
            'AB Testing',
            'Custom UI',
            'Migrating from 1.x to 2.x',
            'FAQ',
          ],
          'Components & Utilities',
          ['CioAsa', 'CioAsaProvider', 'Chat', 'ResultsBlock', 'Button', 'Hooks', 'Utilities'],
        ],
      },
    },
  },
};

export default preview;
