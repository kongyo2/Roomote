import type { ComponentType, SVGProps } from 'react';

import { cn } from '@/lib/utils';

import { RoomoteR } from '../custom/icons/roomote-r';
import { kitAnimatedIcons } from './kit-icons-animated.generated';
import { Ellipsis } from './kit-icons.generated';

type AnimatedIconName = keyof typeof kitAnimatedIcons;

const STATIC_ICONS: Record<
  AnimatedIconName,
  ComponentType<SVGProps<SVGSVGElement>>
> = {
  thinking: Ellipsis,
  symbol: RoomoteR,
};

interface AnimatedIconProps {
  name: AnimatedIconName;
  className?: string;
}

export function AnimatedIcon({ name, className }: AnimatedIconProps) {
  const { svgProps, markup } = kitAnimatedIcons[name];
  const StaticIcon = STATIC_ICONS[name];

  return (
    <span
      data-slot="animated-icon"
      className={cn('inline-flex size-6 shrink-0', className)}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        {...svgProps}
        aria-hidden="true"
        className="size-full motion-reduce:hidden"
        dangerouslySetInnerHTML={{ __html: markup }}
      />
      <StaticIcon aria-hidden="true" className="size-full motion-safe:hidden" />
    </span>
  );
}
