import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

const alertVariants = cva(
  'relative w-full rounded-lg px-4 py-3 text-sm flex gap-2 items-start [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:mt-0.75 border',
  {
    variants: {
      variant: {
        default: 'bg-card text-card-foreground border-border',
        light: 'bg-transparent text-card-foreground border-foreground/10',
        // `**:`, because Alert wraps the title in its own element.
        notice:
          'bg-info-soft border-info/25 text-foreground [&>svg]:text-info **:data-[slot=alert-title]:text-info',
        // The look of the callout utilities, which would win over `border-0`.
        warning:
          'bg-warning-soft border-warning/28 text-foreground [&>svg]:text-warning **:data-[slot=alert-title]:text-warning',
        destructive:
          'bg-destructive-soft border-destructive/28 text-foreground [&>svg]:text-destructive **:data-[slot=alert-title]:text-destructive',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

function flattenAlertChildren(children: React.ReactNode): React.ReactNode[] {
  const flattenedChildren: React.ReactNode[] = [];

  for (const child of React.Children.toArray(children)) {
    if (React.isValidElement(child) && child.type === React.Fragment) {
      flattenedChildren.push(
        ...flattenAlertChildren(
          (child as React.ReactElement<{ children?: React.ReactNode }>).props
            .children,
        ),
      );
      continue;
    }

    flattenedChildren.push(child);
  }

  return flattenedChildren;
}

function Alert({
  className,
  variant,
  children,
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof alertVariants>) {
  const childArray = flattenAlertChildren(children);
  const textChildren: React.ReactNode[] = [];
  const leadingChildren: React.ReactNode[] = [];
  const trailingChildren: React.ReactNode[] = [];
  let sawTextContent = false;

  for (const child of childArray) {
    if (
      React.isValidElement(child) &&
      (child.type === AlertTitle || child.type === AlertDescription)
    ) {
      textChildren.push(child);
      sawTextContent = true;
      continue;
    }

    if (sawTextContent) {
      trailingChildren.push(child);
      continue;
    }

    leadingChildren.push(child);
  }

  return (
    <div
      data-slot="alert"
      role="alert"
      className={cn(
        alertVariants({ variant }),
        'gap-x-2 gap-y-1 md:gap-x-3',
        trailingChildren.length > 0 && 'flex-wrap md:flex-nowrap',
        className,
      )}
      {...props}
    >
      {leadingChildren}
      {textChildren.length > 0 ? (
        <div
          data-slot="alert-content"
          className="flex min-w-0 flex-1 flex-col gap-1"
        >
          {textChildren}
        </div>
      ) : null}
      {trailingChildren.length > 0 ? (
        <div
          data-slot="alert-actions"
          className="flex basis-full flex-col gap-1 md:contents"
        >
          {trailingChildren}
        </div>
      ) : null}
    </div>
  );
}

function AlertTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        'line-clamp-1 min-h-4 text-sm font-semibold tracking-tight',
        className,
      )}
      {...props}
    />
  );
}

function AlertDescription({
  className,
  ...props
}: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        'flex flex-nowrap gap-2 text-sm [&_p]:leading-relaxed [&>svg]:size-4 [&>svg]:translate-y-0.5 [&>svg]:text-current',
        className,
      )}
      {...props}
    />
  );
}

export { Alert, AlertTitle, AlertDescription };
