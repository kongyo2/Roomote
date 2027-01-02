import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';
import { Spinner } from './spinner';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 rounded-lg whitespace-nowrap font-semibold transition-all [&_svg]:pointer-events-none shrink-0 [&_svg]:shrink-0 outline-none aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive cursor-pointer active:opacity-80 disabled:cursor-default',
  {
    variants: {
      variant: {
        default:
          'bg-primary text-primary-foreground hover:bg-primary-hover disabled:bg-muted disabled:text-muted-foreground/60',
        destructive:
          'border border-destructive bg-destructive-soft text-destructive hover:bg-destructive hover:text-destructive-foreground disabled:border-border disabled:bg-muted disabled:text-muted-foreground/60',
        outline:
          'border border-input bg-transparent hover:bg-accent disabled:border-border disabled:bg-transparent disabled:text-muted-foreground/60',
        'destructive-outline':
          'border border-destructive bg-transparent text-destructive hover:bg-destructive-soft disabled:border-border disabled:bg-transparent disabled:text-muted-foreground/60',
        secondary:
          'bg-secondary text-foreground hover:bg-secondary-hover disabled:bg-muted disabled:text-muted-foreground/60',
        ghost:
          'hover:bg-accent hover:text-accent-foreground disabled:hover:bg-transparent disabled:text-muted-foreground/60',
        link: '!px-0.5 b text-secondary-foreground hover:text-foreground underline-offset-4 underline disabled:text-muted-foreground/50 disabled:hover:no-underline',
        bare: 'hover:text-accent-foreground p-0!',
      },
      size: {
        default:
          "text-base h-9 px-4 py-2 [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        xs: "text-xs h-6 gap-1 px-3 has-[>svg]:pl-2.5 has-[>svg]:pr-3 [&_svg:not([class*='size-'])]:size-3",
        sm: "text-sm h-8 gap-1.5 px-3 has-[>svg]:px-4 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "text-lg h-10 px-8 has-[>svg]:px-4 [&_svg:not([class*='size-'])]:size-6",
        icon: "rounded-full [&_svg:not([class*='size-'])]:size-4 p-1.5",
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

const buttonLoadingSpinnerSizes = {
  default: 'default',
  xs: 'sm',
  sm: 'sm',
  lg: 'default',
  icon: 'default',
} as const;

/** A filled button keeps its colours while it works, unlike a disabled one. */
const buttonLoadingClassNames: Partial<
  Record<NonNullable<ButtonVariantProps['variant']>, string>
> = {
  default: 'disabled:bg-primary disabled:text-primary-foreground',
  destructive:
    'disabled:border-destructive disabled:bg-destructive-soft disabled:text-destructive',
};

type ButtonVariantProps = VariantProps<typeof buttonVariants>;

type ButtonAsButtonProps = React.ComponentProps<'button'> &
  ButtonVariantProps & {
    asChild?: false;
    loading?: boolean;
  };

type ButtonAsChildProps = Omit<React.ComponentProps<typeof Slot>, 'children'> &
  ButtonVariantProps & {
    asChild: true;
    children: React.ReactElement;
    loading?: never;
    disabled?: boolean;
  };

type ButtonProps = ButtonAsButtonProps | ButtonAsChildProps;

function Button(props: ButtonProps) {
  const { className, variant, size } = props;

  if (props.asChild) {
    if ('loading' in props && props.loading) {
      throw new Error(
        'Button does not support `loading` when `asChild` is true. Render a native button instead.',
      );
    }

    const {
      asChild: _asChild,
      className: _className,
      variant: _variant,
      size: _size,
      loading: _loading,
      children,
      ...slotProps
    } = props as ButtonAsChildProps & { loading?: boolean };

    return (
      <Slot
        data-slot="button"
        className={cn(buttonVariants({ variant, size, className }))}
        {...slotProps}
      >
        {children}
      </Slot>
    );
  }

  const {
    asChild: _asChild,
    className: _className,
    variant: _variant,
    size: _size,
    loading = false,
    disabled,
    children,
    ...buttonProps
  } = props;
  const spinnerSize = buttonLoadingSpinnerSizes[size ?? 'default'];
  const content = loading ? (
    <>
      <Spinner size={spinnerSize} />
      {children}
    </>
  ) : (
    children
  );

  return (
    <button
      data-slot="button"
      className={cn(
        buttonVariants({ variant, size }),
        loading && buttonLoadingClassNames[variant ?? 'default'],
        className,
      )}
      disabled={disabled || loading}
      {...buttonProps}
    >
      {content}
    </button>
  );
}

export { Button, buttonVariants };
export type { ButtonAsButtonProps };
