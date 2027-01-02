import { render, screen, waitFor } from '@testing-library/react';
import { bundledThemes } from 'shiki';

import { CodeBlock, CodeBlockDiffContent } from './code-block';
import { CODE_THEMES } from './code-themes';
import { streamdownCodeCjkPlugins } from './streamdown-plugins';

type CodePlugin = NonNullable<typeof streamdownCodeCjkPlugins.code>;
type PluginResult = NonNullable<ReturnType<CodePlugin['highlight']>>;

const COMMENT = '// keep the cents';

describe('code themes', () => {
  it('darkens the comments of a reply, also when the result is cached', async () => {
    const plugin = streamdownCodeCjkPlugins.code!;
    const options = {
      code: COMMENT,
      language: 'ts' as const,
      themes: plugin.getThemes(),
    };
    const result = await new Promise<PluginResult>((resolve) => {
      plugin.highlight(options, resolve);
    });

    expect(plugin.getThemes()).toEqual([CODE_THEMES.light, CODE_THEMES.dark]);
    expect(result.tokens[0]?.[0]?.htmlStyle?.color).toBe('#4b535d');
    expect(plugin.highlight(options)).toBe(result);
  });

  it.each(['block', 'diff'])('darkens the comments of a %s', async (kind) => {
    render(
      kind === 'block' ? (
        <CodeBlock code={COMMENT} language="ts" />
      ) : (
        <CodeBlockDiffContent
          lines={[{ type: 'add', content: COMMENT }]}
          language="ts"
        />
      ),
    );

    await waitFor(() =>
      expect(screen.getByText(COMMENT)).toHaveStyle({ color: '#4b535d' }),
    );
  });

  it('still replaces the comment colour that the light theme defines', async () => {
    const { default: theme } = await bundledThemes[CODE_THEMES.light]();
    const comment = theme.tokenColors?.find((rule) =>
      [rule.scope].flat().includes('comment'),
    );

    expect(comment?.settings.foreground?.toLowerCase()).toBe('#66707b');
  });
});
