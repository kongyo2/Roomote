import { AnimatedIcon, LoaderCircle } from '@/components/system';

import { cn } from '@/lib/utils';

type LoadingProps = Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> & {
  layout?:
    | 'authenticated'
    | 'centered'
    | 'landing'
    | 'public'
    | 'unauthenticated';
};

/**
 * With a `layout` it fills a page and shows the Roomote mark. Without one it
 * stands in for the icon of a button, so it keeps that button's colour.
 */
export const Loading = ({ className, layout, ...props }: LoadingProps) => (
  <div
    className={cn(
      'flex items-center justify-center',
      {
        'h-[calc(var(--effective-viewport-height)*0.75)]':
          layout === 'authenticated',
      },
      className,
    )}
    {...props}
  >
    {layout ? (
      <AnimatedIcon name="symbol" className="size-8 text-primary" />
    ) : (
      <LoaderCircle className="animate-spin" />
    )}
  </div>
);
