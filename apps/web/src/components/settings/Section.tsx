import {
  Card,
  CardHeader,
  CardTitle,
  CardAction,
  CardContent,
  CardFooter,
} from '@/components/system';
import { cn } from '@/lib/utils';
import type { LucideIcon } from '@/components/system';
import { createElement, isValidElement } from 'react';

function isIconComponent(
  icon: LucideIcon | React.ReactNode,
): icon is LucideIcon {
  return (
    typeof icon === 'function' ||
    (typeof icon === 'object' &&
      icon !== null &&
      !isValidElement(icon) &&
      'render' in icon)
  );
}

type SectionProps = {
  icon?: LucideIcon | React.ReactNode;
  title: React.ReactNode;
  action?: React.ReactNode;
  /** Put a wide action on its own row under the title on narrow screens. */
  stackActionOnMobile?: boolean;
  footer?: React.ReactNode;
  children: React.ReactNode;
};

export const Section = ({
  icon,
  title,
  action,
  stackActionOnMobile = false,
  footer,
  children,
}: SectionProps) => {
  const iconElement = isIconComponent(icon)
    ? createElement(icon, { className: 'size-4 shrink-0' })
    : icon;

  return (
    <Card className="gap-0 p-0">
      <CardHeader
        className={cn(
          'px-4 flex items-center w-full h-14',
          stackActionOnMobile && 'max-sm:h-auto max-sm:py-3',
        )}
      >
        <CardTitle
          className={cn(
            'flex items-center gap-2 w-full',
            stackActionOnMobile && 'max-sm:flex-wrap',
          )}
        >
          {iconElement}
          <span className={cn('grow', stackActionOnMobile && 'max-sm:basis-0')}>
            {title}
          </span>
          {action && (
            <CardAction className={cn(stackActionOnMobile && 'max-sm:w-full')}>
              {action}
            </CardAction>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="border-t border-border space-y-3 p-4">
        {children}
      </CardContent>
      {footer && <CardFooter align="start">{footer}</CardFooter>}
    </Card>
  );
};
