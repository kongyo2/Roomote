import { visit, SKIP } from 'unist-util-visit';

import type { Parent } from 'unist';
import type { Root, Link } from 'mdast';

const ARTIFACT_URL_PREFIX = 'https://__artifact__/';

const ARTIFACT_PATH_PATTERN = /^(?:plans|artifacts)\//;

const isAbsoluteUrl = (url: string): boolean =>
  /^(?:https?:\/\/|\/\/|mailto:|tel:)/.test(url);

export function remarkArtifactLinks() {
  return (tree: Root) => {
    visit(
      tree,
      'link',
      (node: Link, index: number | undefined, parent: Parent | undefined) => {
        if (ARTIFACT_PATH_PATTERN.test(node.url)) {
          node.url = `${ARTIFACT_URL_PREFIX}${node.url}`;
          return;
        }

        if (isAbsoluteUrl(node.url)) {
          return;
        }

        if (parent && index !== undefined) {
          parent.children.splice(index, 1, ...node.children);
          return [SKIP, index] as const;
        }
      },
    );
  };
}
