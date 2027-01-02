import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { compileMDX } from 'next-mdx-remote/rsc';
import remarkGfm from 'remark-gfm';

import { SETUP_MODEL_PROVIDER_IDS } from '@roomote/types';
import { getDocsPage } from '@/lib/docs-content';

import { docsMdxComponents } from './DocsMdx';
import { getSetupDocsPath } from './setup-docs';

type DocsComponents = Parameters<typeof compileMDX>[0]['components'];
type SetupDocsStep = Parameters<typeof getSetupDocsPath>[0];

// A record, so that a new setup step fails type-checking until it is listed.
const SETUP_DOCS_STEPS: Record<SetupDocsStep, true> = {
  welcome: true,
  'email-account': true,
  'email-password': true,
  inference: true,
  'env-vars': true,
};

const panelPages = [
  ...new Set(
    [
      ...(Object.keys(SETUP_DOCS_STEPS) as SetupDocsStep[]).map((step) =>
        getSetupDocsPath(step),
      ),
      ...SETUP_MODEL_PROVIDER_IDS.map((id) =>
        getSetupDocsPath('env-vars', { modelProvider: id }),
      ),
    ].filter((path) => path !== null),
  ),
];

/** Renders MDX with the options the setup page uses. */
async function renderDocs(
  source: string,
  components: DocsComponents = docsMdxComponents,
) {
  const { content } = await compileMDX({
    source,
    components,
    options: { mdxOptions: { remarkPlugins: [remarkGfm] } },
  });

  return render(content);
}

async function getPageSource(path: string) {
  const page = await getDocsPage(path);
  if (!page) throw new Error(`Missing documentation page: ${path}`);
  return page.source;
}

describe('docsMdxComponents', () => {
  it('opens documentation links in a new tab', () => {
    const DocsLink = docsMdxComponents.a;

    render(
      <DocsLink href="/self-hosting" target="_blank">
        Self-hosting
      </DocsLink>,
    );

    const link = screen.getByRole('link', { name: 'Self-hosting' });
    expect(link).toHaveAttribute(
      'href',
      'https://docs.roomote.dev/self-hosting',
    );
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('covers the pages the setup panel can show', () => {
    expect(panelPages).toEqual(
      expect.arrayContaining([
        'self-hosting',
        'models',
        'providers/inference/ollama',
      ]),
    );
  });

  describe.each(panelPages)('%s', (path) => {
    it('renders', async () => {
      const { container } = await renderDocs(await getPageSource(path));

      expect(container).not.toBeEmptyDOMElement();
    });

    it('maps every element explicitly', async () => {
      // Without the wrapper there is no fallback, so MDX throws and names any
      // element that is missing from the map.
      const { wrapper: _wrapper, ...explicitComponents } = docsMdxComponents;
      const { container } = await renderDocs(
        await getPageSource(path),
        explicitComponents,
      );

      expect(container).not.toBeEmptyDOMElement();
    });

    it('uses the logo hosted with the docs whenever they have one', async () => {
      const { container } = await renderDocs(await getPageSource(path));
      const logos = resolve(process.cwd(), '../docs/logo/integrations');

      for (const image of container.querySelectorAll('img')) {
        const src = image.getAttribute('src') ?? '';
        const icon = src.match(/simple-icons\/(.+)\.svg/)?.[1];

        if (icon) {
          expect(existsSync(`${logos}/${icon}.svg`), icon).toBe(false);
          expect(existsSync(`${logos}/${icon}.png`), icon).toBe(false);
        } else {
          expect(src).toMatch(/^\/docs\//);
          expect(
            existsSync(
              resolve(process.cwd(), '..', src.replace(/^\/docs/, 'docs')),
            ),
            src,
          ).toBe(true);
        }
      }
    });
  });

  it('expands and collapses an accordion', async () => {
    await renderDocs(
      '<Accordion title="More details">\n  Hidden\n</Accordion>',
    );

    const trigger = screen.getByRole('button', { name: 'More details' });
    expect(screen.queryByText('Hidden')).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(screen.getByText('Hidden')).toBeVisible();

    fireEvent.click(trigger);
    expect(screen.queryByText('Hidden')).not.toBeInTheDocument();
  });

  it('renders the title and children of unknown elements', async () => {
    await renderDocs(`
Before <Unknown>inline</Unknown>

<Mystery title="Mystery title">
  Mystery **content**
</Mystery>

<Tree>
  <Tree.Folder>Nested content</Tree.Folder>
</Tree>

<Empty />

<Tip>Known content</Tip>
`);

    expect(screen.getByText(/^Before/)).toHaveTextContent('Before inline');
    expect(screen.getByText('Mystery title')).toBeInTheDocument();
    expect(screen.getByText('content')).toBeInTheDocument();
    expect(screen.getByText('Nested content')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Known content');
  });
});
