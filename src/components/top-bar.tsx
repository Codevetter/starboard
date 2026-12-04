'use client';

import {
  ArrowUpDown,
  ArrowDown,
  ArrowUp,
  Check,
  Database,
  FolderKanban,
  History,
  LayoutGrid,
  List,
  Loader2,
  LogOut,
  Menu,
  Info,
  PanelLeft,
  RefreshCw,
  Star,
  Wrench,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { signOut, useSession } from 'next-auth/react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SearchOrTitle } from '@/components/top-bar-search';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import type { SortOption } from '@/hooks/use-starred-repos';
import { getAvatarImageAttrs } from '@/lib/avatar';

const sortLabels: Record<SortOption, string> = {
  relevance: 'Relevance',
  'recently-starred': 'Recently Starred',
  'most-stars': 'Stars',
  'fastest-growing': 'Fastest Growing',
  'recently-updated': 'Last Updated',
  'name-az': 'Name A-Z',
};

interface TopBarProps {
  title?: string;
  description?: string;
  searchQuery?: string;
  onSearchChange?: (query: string) => void;
  searchPlaceholder?: string;
  sortBy?: SortOption;
  onSortChange?: (sort: SortOption) => void;
  sortOptions?: readonly SortOption[];
  sortReversed?: boolean;
  onReverseSort?: () => void;
  viewMode?: 'grid' | 'list';
  onViewModeChange?: (mode: 'grid' | 'list') => void;
  onMenuClick?: () => void;
  repoCount?: number;
  repoCountDescription?: string;
  hasActiveFilters?: boolean;
  onClearFilters?: () => void;
  syncing?: boolean;
  onSync?: () => void;
}

function RepoCountDisplay({
  repoCount,
  repoCountDescription,
}: {
  repoCount: number;
  repoCountDescription?: string;
}) {
  const label = `${repoCount} ${repoCount === 1 ? 'repo' : 'repos'}`;
  if (repoCountDescription) {
    return (
      <button
        type="button"
        aria-label={`${repoCount} ${repoCount === 1 ? 'repository' : 'repositories'}; how Discover selects repositories`}
        aria-describedby="repository-count-explanation"
        className="group relative hidden shrink-0 items-center gap-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:text-foreground lg:inline-flex"
      >
        {label}
        <Info className="size-3.5" aria-hidden="true" />
        <span
          id="repository-count-explanation"
          role="tooltip"
          className="pointer-events-none absolute right-0 top-full z-50 mt-2 w-72 rounded-md border bg-popover p-3 text-left text-xs leading-relaxed text-popover-foreground opacity-0 shadow-md transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
        >
          {repoCountDescription}
        </span>
      </button>
    );
  }
  return <span className="hidden shrink-0 text-sm text-muted-foreground lg:inline">{label}</span>;
}

function SyncButton({ syncing, onSync }: { syncing?: boolean; onSync: () => void }) {
  return (
    <Button
      variant="outline"
      size="sm"
      className={`shrink-0 gap-1.5 text-xs transition-all${syncing ? ' border-primary/50 text-primary' : ''}`}
      onClick={onSync}
      disabled={syncing}
    >
      {syncing ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
      <span className="hidden sm:inline">{syncing ? 'Syncing…' : 'Sync'}</span>
    </Button>
  );
}

interface SortMenuProps {
  sortBy: SortOption;
  onSortChange: (s: SortOption) => void;
  sortOptions: readonly SortOption[];
  reversed: boolean;
  onReverse?: () => void;
}

function SortMenu({ sortBy, onSortChange, sortOptions, reversed, onReverse }: SortMenuProps) {
  const ascending = (sortBy === 'name-az') !== reversed;
  const DirectionIcon = ascending ? ArrowUp : ArrowDown;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-11 shrink-0 gap-2 px-3 sm:h-8"
          aria-label={`Sort repositories: ${sortLabels[sortBy]}, ${reversed ? 'reversed' : 'default'} order`}
        >
          <DirectionIcon className="size-3.5" />
          <span className="hidden md:inline">
            {sortBy === 'name-az' && reversed ? 'Name Z-A' : sortLabels[sortBy]}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {sortOptions.map((value) => (
          <DropdownMenuItem
            key={value}
            onClick={() => onSortChange(value)}
            className="justify-between"
          >
            {sortLabels[value]}
            {sortBy === value && <Check className="size-4 text-primary" />}
          </DropdownMenuItem>
        ))}
        {onReverse && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onReverse} className="justify-between">
              <span className="flex items-center gap-2">
                <ArrowUpDown className="size-4" />
                Reverse order
              </span>
              {reversed && <Check className="size-4 text-primary" />}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UserMenu({
  session,
  userAvatar,
}: {
  session: ReturnType<typeof useSession>['data'];
  userAvatar: ReturnType<typeof getAvatarImageAttrs> | null;
}) {
  const user = session?.user;
  const userName = user?.name ?? 'User';
  const userEmail = user?.email ?? '';
  const initial = user?.name?.[0]?.toUpperCase() ?? '?';
  const hasImage = Boolean(user?.image);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-11 shrink-0 overflow-hidden rounded-full sm:size-9"
        >
          {hasImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={userAvatar!.src}
              srcSet={userAvatar!.srcSet}
              sizes={userAvatar!.sizes}
              alt={userName}
              className="size-8 rounded-full"
              width={32}
              height={32}
              loading="eager"
              decoding="async"
              fetchPriority="high"
            />
          ) : (
            <div className="flex size-8 items-center justify-center rounded-full bg-muted text-xs font-medium">
              {initial}
            </div>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <div className="px-2 py-1.5">
          <p className="text-sm font-medium">{userName}</p>
          <p className="text-xs text-muted-foreground">{userEmail}</p>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() => signOut({ callbackUrl: '/' })}
          className="gap-2 text-destructive focus:text-destructive"
        >
          <LogOut className="size-4" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MobileNavDropdown({
  navigationItems,
}: {
  navigationItems: Array<{ href: string; label: string; icon: typeof Database; active?: boolean }>;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-11 shrink-0 sm:hidden"
          aria-label="Open product navigation"
        >
          <Menu className="size-5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44 sm:hidden">
        {navigationItems.map((item) => {
          const Icon = item.icon;
          return (
            <DropdownMenuItem key={item.href} asChild className={item.active ? 'bg-accent' : ''}>
              <Link href={item.href} prefetch={false}>
                <Icon className="size-4" />
                {item.label}
              </Link>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function DesktopNavButtons({
  navigationItems,
}: {
  navigationItems: Array<{ href: string; label: string; icon: typeof Database; active?: boolean }>;
}) {
  return (
    <div className="hidden shrink-0 items-center rounded-md border p-0.5 sm:flex">
      {/* prefetch=false: after login, default Link prefetch floods the Worker
          with concurrent RSC requests and Cloudflare answers 429. */}
      {navigationItems.map((item) => {
        const Icon = item.icon;
        return (
          <Button
            key={item.href}
            asChild
            variant={item.active ? 'secondary' : 'ghost'}
            size="sm"
            className="h-7 gap-1.5 px-2 text-xs"
          >
            <Link href={item.href} prefetch={false}>
              <Icon className="size-3.5" />
              {item.label}
            </Link>
          </Button>
        );
      })}
    </div>
  );
}

function ViewModeToggle({
  viewMode,
  onViewModeChange,
}: {
  viewMode: 'grid' | 'list';
  onViewModeChange: (m: 'grid' | 'list') => void;
}) {
  return (
    <ToggleGroup
      type="single"
      value={viewMode}
      onValueChange={(v) => {
        if (v) onViewModeChange(v as 'grid' | 'list');
      }}
      variant="outline"
      size="sm"
      className="hidden sm:flex"
    >
      <ToggleGroupItem value="grid" aria-label="Grid view">
        <LayoutGrid className="size-4" />
      </ToggleGroupItem>
      <ToggleGroupItem value="list" aria-label="List view">
        <List className="size-4" />
      </ToggleGroupItem>
    </ToggleGroup>
  );
}

function buildNavigationItems(pathname: string | null, status: string) {
  const isDiscover =
    (pathname?.startsWith('/discover') ?? false) || pathname === '/catalog-updates';
  const isProjects = pathname?.startsWith('/projects') ?? false;
  const isTools = pathname?.startsWith('/tools') ?? false;
  // Library owns starred repositories and shared lists; catalog history belongs
  // to Discover. Repository detail pages (/explore/*) highlight nothing.
  const isLibrary =
    (pathname?.startsWith('/stars') ?? false) || (pathname?.startsWith('/lists') ?? false);
  const isAuthed = status === 'authenticated';
  return [
    { href: '/discover', label: 'Discover', icon: Database, active: isDiscover, visible: true },
    {
      href: '/projects',
      label: 'Projects',
      icon: FolderKanban,
      active: isProjects,
      visible: isAuthed,
    },
    { href: '/tools', label: 'Tools', icon: Wrench, active: isTools, visible: true },
    {
      href: '/stars',
      label: 'Library',
      icon: Star,
      active: isLibrary,
      visible: isAuthed,
    },
  ].filter((item) => item.visible);
}

function ClearFiltersButton({ onClearFilters }: { onClearFilters: () => void }) {
  return (
    <Button
      variant="outline"
      size="sm"
      className="shrink-0 gap-1.5 text-xs"
      onClick={onClearFilters}
    >
      <X className="size-3" />
      <span className="hidden sm:inline">Clear filters</span>
      <span className="sm:hidden">Clear</span>
    </Button>
  );
}

function CatalogUpdatesButton({ pathname }: { pathname: string | null }) {
  if (!pathname?.startsWith('/discover')) return null;
  return (
    <Button asChild variant="outline" size="sm" className="h-11 shrink-0 gap-2 sm:h-8">
      <Link href="/catalog-updates" prefetch={false} aria-label="Catalog updates">
        <History className="size-3.5" />
        <span className="sm:hidden">Updates</span>
        <span className="hidden sm:inline">Catalog updates</span>
      </Link>
    </Button>
  );
}

function RepositoryCatalogButton({ pathname }: { pathname: string | null }) {
  if (!pathname?.startsWith('/discover')) return null;
  return (
    <Button asChild variant="outline" size="sm" className="h-11 shrink-0 gap-2 sm:h-8">
      <Link href="/explore" prefetch={false}>
        Browse A–Z
      </Link>
    </Button>
  );
}

export function TopBar(props: TopBarProps) {
  const {
    title,
    description,
    searchQuery,
    onSearchChange,
    searchPlaceholder,
    sortBy,
    onSortChange,
    sortOptions,
    sortReversed = false,
    onReverseSort,
    viewMode,
    onViewModeChange,
    onMenuClick,
    repoCount,
    repoCountDescription,
    hasActiveFilters,
    onClearFilters,
    syncing,
    onSync,
  } = props;
  const { data: session, status } = useSession();
  const pathname = usePathname();
  const userAvatar = session?.user?.image ? getAvatarImageAttrs(session.user.image, 32) : null;
  const visibleSortOptions = sortOptions ?? (Object.keys(sortLabels) as SortOption[]);
  const navigationItems = buildNavigationItems(pathname, status);
  const isAuthenticated = status === 'authenticated';

  return (
    <header className="sticky top-0 z-30 flex flex-wrap items-center gap-2 border-b bg-background/80 px-3 py-2.5 backdrop-blur-sm sm:gap-3 sm:px-4 sm:py-3 md:px-6">
      {onMenuClick && (
        <Button
          variant="ghost"
          size="icon"
          className="size-11 shrink-0 md:hidden"
          onClick={onMenuClick}
          aria-label="Toggle sidebar"
        >
          <PanelLeft className="size-5" />
        </Button>
      )}

      <SearchOrTitle
        title={title}
        description={description}
        searchQuery={searchQuery}
        onSearchChange={onSearchChange}
        searchPlaceholder={searchPlaceholder}
      />

      <MobileNavDropdown navigationItems={navigationItems} />
      <DesktopNavButtons navigationItems={navigationItems} />

      {typeof repoCount === 'number' && (
        <RepoCountDisplay repoCount={repoCount} repoCountDescription={repoCountDescription} />
      )}

      <CatalogUpdatesButton pathname={pathname} />
      <RepositoryCatalogButton pathname={pathname} />

      {onSync && <SyncButton syncing={syncing} onSync={onSync} />}

      {hasActiveFilters && onClearFilters && <ClearFiltersButton onClearFilters={onClearFilters} />}

      {sortBy && onSortChange && (
        <SortMenu
          sortBy={sortBy}
          onSortChange={onSortChange}
          sortOptions={visibleSortOptions}
          reversed={sortReversed}
          onReverse={onReverseSort}
        />
      )}

      {viewMode && onViewModeChange && (
        <ViewModeToggle viewMode={viewMode} onViewModeChange={onViewModeChange} />
      )}

      {isAuthenticated ? (
        <UserMenu session={session} userAvatar={userAvatar} />
      ) : (
        <Button asChild size="sm" className="shrink-0">
          <Link href="/login" prefetch={false}>
            Connect GitHub
          </Link>
        </Button>
      )}
    </header>
  );
}
