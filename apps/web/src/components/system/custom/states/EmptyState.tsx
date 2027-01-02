import React from 'react';

import { CircleOff } from '../../primitives/icons';
import { type StateContainerProps, StateContainer } from './StateContainer';

export function EmptyState({
  icon,
  iconClassName = 'text-muted-foreground',
  title,
  description,
  containerClassName,
}: StateContainerProps) {
  return (
    <StateContainer
      icon={icon ?? <CircleOff className="size-6 text-muted-foreground" />}
      iconClassName={iconClassName}
      title={title}
      description={description}
      containerClassName={containerClassName}
    />
  );
}
