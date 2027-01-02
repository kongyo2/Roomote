import type { ComponentProps, ReactElement, ReactNode } from 'react';
import {
  Alert,
  AlertDescription,
  AlertTriangle,
  ChevronDown,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Info,
} from '@/components/system';
import { DOCS_BASE_URL } from '@/lib/docs';

function DocsLink({ href = '', ...props }: ComponentProps<'a'>) {
  const resolvedHref = href.startsWith('/') ? `${DOCS_BASE_URL}${href}` : href;

  return (
    <a
      {...props}
      href={resolvedHref}
      target="_blank"
      rel="noopener noreferrer"
    />
  );
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <Alert variant="warning" className="my-6">
      <AlertTriangle />
      <AlertDescription className="block [&_p]:m-0">
        {children}
      </AlertDescription>
    </Alert>
  );
}

function Tip({ children }: { children: ReactNode }) {
  return (
    <Alert variant="notice" className="my-6">
      <Info />
      <AlertDescription className="block [&_p]:m-0">
        {children}
      </AlertDescription>
    </Alert>
  );
}

function Accordion({
  title,
  defaultOpen,
  children,
}: {
  title: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <Collapsible
      defaultOpen={defaultOpen}
      className="my-6 rounded-lg border border-border"
    >
      <CollapsibleTrigger className="group flex w-full cursor-pointer items-center justify-between gap-2 px-4 py-3 text-left font-medium">
        {title}
        <ChevronDown className="size-4 shrink-0 transition-transform group-data-[state=open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3 px-4 pb-4">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

function Steps({ children }: { children: ReactNode }) {
  return <ol className="my-6 space-y-5">{children}</ol>;
}

function Step({ title, children }: { title: string; children: ReactNode }) {
  return (
    <li className="relative border-l border-border pl-5 before:absolute before:-left-2 before:grid before:size-4 before:place-items-center before:rounded-full before:bg-primary before:text-[10px] before:font-semibold before:text-primary-foreground before:content-[counter(list-item)]">
      <p className="font-medium">{title}</p>
      <div className="mt-1 [&_p]:my-0">{children}</div>
    </li>
  );
}

function IntegrationName({
  href,
  icon,
  name,
}: {
  href: string;
  icon: string;
  name: string;
}) {
  const manualIcons: Record<string, string> = {
    bedrock: '/docs/logo/integrations/bedrock.svg',
    daytona: '/docs/logo/integrations/daytona.svg',
    e2b: '/docs/logo/integrations/e2b.svg',
    blaxel: '/docs/logo/integrations/blaxel.svg',
    azure: '/docs/logo/integrations/azure.svg',
    typesafe: '/docs/logo/integrations/typesafe.svg',
    openai: '/docs/logo/integrations/openai.svg',
    openrouter: '/docs/logo/integrations/openrouter.svg',
    kimi: '/docs/logo/integrations/kimi.svg',
    moonshot: '/docs/logo/integrations/moonshot.svg',
    requesty: '/docs/logo/integrations/requesty.png',
  };
  const iconSrc =
    manualIcons[icon] ??
    (icon.startsWith('/')
      ? `/docs${icon}`
      : `https://api.iconify.design/simple-icons/${icon}.svg?color=currentColor`);

  return (
    <DocsLink href={href} className="inline-flex items-center gap-1.5">
      {/* This mirrors the Mintlify snippet and external icons do not need Next optimization. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={iconSrc} alt="" aria-hidden className="size-4" />
      <span>{name}</span>
    </DocsLink>
  );
}

/** Stands in for a documentation element that has no mapping below. */
function UnknownElement({
  title,
  children,
}: {
  title?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <>
      {title ? <span className="block font-medium">{title}</span> : null}
      {children}
    </>
  );
}

type MdxContentProps = { components?: Record<string, unknown> };

/**
 * MDX throws while building the page when an element has no mapping, which
 * would take down the whole setup page. It only reports the missing name in the
 * error message, so build the content here, and fill in each name it reports.
 * The generated content function is synchronous and uses no hooks.
 */
function DocsContent({
  children,
}: {
  children: ReactElement<
    MdxContentProps,
    (props: MdxContentProps) => ReactNode
  >;
}) {
  const components: Record<string, unknown> = { ...children.props.components };

  for (;;) {
    try {
      return children.type({ ...children.props, components });
    } catch (error) {
      const missingName =
        error instanceof Error
          ? error.message.match(
              /^Expected (?:component|object) `([^`]+)` to be defined/,
            )?.[1]
          : undefined;
      if (!missingName) throw error;

      // A name such as `Tree.Folder` is a property of the `Tree` component.
      const path = missingName.split('.');
      const key = path.pop()!;
      const owner = path.reduce(
        (value, segment) => value[segment] as Record<string, unknown>,
        components,
      );
      owner[key] = UnknownElement.bind(null);
    }
  }
}

export const docsMdxComponents = {
  wrapper: DocsContent,
  a: DocsLink,
  Accordion,
  Warning,
  Tip,
  Steps,
  Step,
  IntegrationName,
};
