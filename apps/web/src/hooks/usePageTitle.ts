'use client';

import { useEffect } from 'react';

import { PRODUCT_NAME } from '@roomote/types';

const BASE_TITLE = PRODUCT_NAME;

let hydrationHandled = false;

export function usePageTitle(title: string | null | undefined) {
  useEffect(() => {
    if (title == null) {
      return;
    }

    const fullTitle = `${title} | ${BASE_TITLE}`;

    if (!hydrationHandled) {
      hydrationHandled = true;

      const titleElement = document.querySelector('title');

      if (titleElement) {
        const observer = new MutationObserver(() => {
          observer.disconnect();
          document.title = fullTitle;
        });

        observer.observe(titleElement, {
          childList: true,
          characterData: true,
          subtree: true,
        });

        const fallbackTimeout = setTimeout(() => {
          observer.disconnect();
          document.title = fullTitle;
        }, 2_000);

        return () => {
          observer.disconnect();
          clearTimeout(fallbackTimeout);
        };
      }
    }

    document.title = fullTitle;
  }, [title]);
}
