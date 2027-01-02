'use client';

import { useState } from 'react';
import Link from 'next/link';

import { cn } from '@/lib/utils';
import { BrandIcon, Button, Plus, Search } from '@/components/system';
import { useCommandPalette } from '@/components/layout/CommandPaletteContext';
import { NewTaskDialog } from '@/components/tasks/NewTaskDialog';
import { useAuthorizedUser } from '@/hooks/useUser';

import { ChatWidgetButton } from '../ChatWidgetButton';
import { UserMenu } from '../UserMenu';

import { NavbarDrawer } from './NavbarDrawer';

type NavbarHeaderProps = Omit<React.HTMLAttributes<HTMLDivElement>, 'children'>;

export const NavbarHeader = ({ className, ...props }: NavbarHeaderProps) => {
  const { setOpen: openCommandPalette } = useCommandPalette();
  const [isNewTaskDialogOpen, setIsNewTaskDialogOpen] = useState(false);
  useAuthorizedUser();

  return (
    <>
      <div
        className={cn(
          'flex items-center justify-between gap-2 h-(--header-height) mx-auto px-1 pr-2 md:pr-5',
          className,
        )}
        {...props}
      >
        <NavbarDrawer onNewSession={() => setIsNewTaskDialogOpen(true)} />
        <Link href="/" className="shrink-0">
          <BrandIcon
            icon="roomote"
            name="Roomote"
            className="block size-7 cursor-pointer text-primary transition-all duration-300 hover:scale-105 hover:opacity-80"
          />
        </Link>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setIsNewTaskDialogOpen(true)}
          aria-label="New Session"
          className="size-9 text-muted-foreground hover:bg-sidebar-accent"
        >
          <Plus className="size-5" />
        </Button>
        <div className="flex-1" />
        <div className="hidden md:flex items-center gap-2">
          <UserMenu />
        </div>
        <div className="flex md:hidden items-center gap-2">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => openCommandPalette(true)}
            aria-label="Search"
            className="size-9 text-muted-foreground hover:bg-sidebar-accent"
          >
            <Search className="size-5" />
          </Button>
          <ChatWidgetButton />
          <UserMenu />
        </div>
      </div>
      <NewTaskDialog
        open={isNewTaskDialogOpen}
        onOpenChange={setIsNewTaskDialogOpen}
      />
    </>
  );
};
