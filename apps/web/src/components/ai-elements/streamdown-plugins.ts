import { cjk } from '@streamdown/cjk';
import { type CodeHighlighterPlugin, createCodePlugin } from '@streamdown/code';
import { math } from '@streamdown/math';
import { mermaid } from '@streamdown/mermaid';
import type { PluginConfig } from 'streamdown';

import { CODE_THEMES, makeCommentsReadable } from './code-themes';

const baseCode = createCodePlugin({
  themes: [CODE_THEMES.light, CODE_THEMES.dark],
});

const code: CodeHighlighterPlugin = {
  ...baseCode,
  highlight: (options, callback) => {
    const cached = baseCode.highlight(
      options,
      callback && ((result) => callback(makeCommentsReadable(result))),
    );

    return cached && makeCommentsReadable(cached);
  },
};

export const streamdownPlugins: PluginConfig = {
  code,
  mermaid,
  math,
  cjk,
};

export const streamdownCodeMermaidCjkPlugins: PluginConfig = {
  code,
  mermaid,
  cjk,
};

export const streamdownCodeCjkPlugins: PluginConfig = {
  code,
  cjk,
};
