<script lang="ts" module>
  export const menuButtonId = 'top-menu-button';
</script>

<script lang="ts">
  import { clickOutside } from '#lib/actions/click-outside.ts';
  import NotificationPanel from '#lib/components/shared-components/navigation-bar/NotificationPanel.svelte';
  import SearchBar from '#lib/components/shared-components/search-bar/SearchBar.svelte';
  import ViewSwitcherButton from '#lib/components/timeline/ViewSwitcherButton.svelte';
  import SkipLink from '#lib/elements/SkipLink.svelte';
  import { authManager } from '#lib/managers/auth-manager.svelte.ts';
  import { pageFilterManager } from '#lib/managers/page-filter-manager.svelte.ts';
  import { privateModeManager } from '#lib/managers/private-mode-manager.svelte.ts';
  import PrivateModePinModal from '#lib/modals/PrivateModePinModal.svelte';
  import { createQuery } from '#lib/queries/client.ts';
  import { getNotificationsQuery } from '#lib/queries/notification.query.ts';
  import { Route } from '#lib/route.ts';
  import { getGlobalActions } from '#lib/services/app.service.ts';
  import { mediaQueryManager } from '#lib/stores/media-query-manager.svelte.ts';
  import { sidebarStore } from '#lib/stores/sidebar.svelte.ts';
  import { handleError } from '#lib/utils/handle-error.ts';
  import { ActionButton, Button, IconButton, Logo, modalManager } from '@immich/ui';
  import {
    mdiArrowLeft,
    mdiBellBadge,
    mdiBellOutline,
    mdiLockOpenVariantOutline,
    mdiLockOutline,
    mdiMagnify,
    mdiMenu,
    mdiTrayArrowUp,
  } from '@mdi/js';
  import { tick, type Snippet } from 'svelte';
  import { t } from 'svelte-i18n';
  import { page } from '$app/state';
  import ThemeButton from '../ThemeButton.svelte';
  import UserAvatar from '../UserAvatar.svelte';
  import AccountInfoPanel from './AccountInfoPanel.svelte';

  type Props = {
    onUploadClick?: () => void;
    /** page specific buttons shown between the view switcher and the private mode toggle */
    buttons?: Snippet;
    // TODO: remove once this is only used in <AppShellHeader>
    noBorder?: boolean;
  };

  let { onUploadClick, buttons, noBorder = false }: Props = $props();

  let shouldShowAccountInfoPanel = $state(false);
  let shouldShowNotificationPanel = $state(false);
  let innerWidth: number = $state(0);
  // on a phone the search bar covers the navigation bar while it is open
  let isSearchOpen = $state(false);
  let searchBar = $state<SearchBar>();

  // the search page would leave the page that a suggestion can filter
  const onSearchClick = async (event: MouseEvent) => {
    if (!pageFilterManager.isAvailable) {
      return;
    }
    event.preventDefault();
    isSearchOpen = true;
    await tick();
    searchBar?.focus();
  };

  const query = createQuery(getNotificationsQuery);
  const unreadCount = $derived(query.data?.length ?? 0);
  const hasUnreadNotifications = $derived(unreadCount > 0);

  const { Cast } = $derived(getGlobalActions($t));

  const handlePrivateModeToggle = async () => {
    if (!privateModeManager.enabled) {
      await modalManager.show(PrivateModePinModal, {});
      return;
    }

    try {
      await privateModeManager.disable();
    } catch (error) {
      handleError(error, $t('errors.unable_to_disable_private_mode'));
    }
  };
</script>

<svelte:window bind:innerWidth />

<nav id="dashboard-navbar" class="h-(--navbar-height) w-dvw text-sm max-md:h-(--navbar-height-md)">
  <SkipLink text={$t('skip_to_content')} />
  <div
    class="grid h-full grid-cols-[--spacing(28)_auto] items-center py-2 sm:grid-cols-[--spacing(32)_auto] sidebar:grid-cols-[--spacing(64)_auto] {noBorder
      ? ''
      : 'border-b'}"
  >
    <div class="mx-2 flex flex-row items-center gap-1 sm:mx-4">
      <IconButton
        id={menuButtonId}
        shape="round"
        color="secondary"
        variant="ghost"
        size="medium"
        aria-label={$t('main_menu')}
        icon={mdiMenu}
        onclick={() => {
          sidebarStore.toggle();
        }}
        onmousedown={(event: MouseEvent) => {
          if (sidebarStore.isOpen) {
            // stops event from reaching the default handler when clicking outside of the sidebar
            event.stopPropagation();
          }
        }}
        class="sidebar:hidden"
      />
      <a data-sveltekit-preload-data="hover" href={Route.photos()}>
        <Logo variant={mediaQueryManager.isFullSidebar ? 'inline' : 'icon'} class="max-md:h-12" />
      </a>
    </div>
    <div class="flex justify-between gap-4 pe-2 sm:pe-6 lg:gap-8">
      <div
        class="w-full max-w-5xl flex-1 tall:ps-0 {isSearchOpen
          ? 'max-sm:absolute max-sm:inset-x-0 max-sm:top-0 max-sm:z-2 max-sm:flex max-sm:h-(--navbar-height-md) max-sm:items-center max-sm:gap-1 max-sm:bg-light max-sm:px-2'
          : 'max-sm:hidden'}"
      >
        {#if isSearchOpen}
          <IconButton
            shape="round"
            color="secondary"
            variant="ghost"
            size="medium"
            class="shrink-0 sm:hidden"
            icon={mdiArrowLeft}
            aria-label={$t('back')}
            onclick={() => (isSearchOpen = false)}
          />
        {/if}
        <SearchBar bind:this={searchBar} grayTheme={true} onDone={() => (isSearchOpen = false)} />
      </div>

      <section class="flex w-full place-items-center justify-end gap-0 sm:w-auto sm:gap-1 md:gap-2">
        <IconButton
          color="secondary"
          shape="round"
          variant="ghost"
          size="medium"
          icon={mdiMagnify}
          href={Route.search()}
          onclick={onSearchClick}
          id="search-button"
          class="sm:hidden"
          aria-label={$t('go_to_search')}
        />

        {#if !page.url.pathname.includes('/admin') && onUploadClick}
          <Button
            leadingIcon={mdiTrayArrowUp}
            onclick={onUploadClick}
            class="hidden lg:flex"
            variant="ghost"
            size="medium"
            color="secondary"
          >
            {$t('upload')}
          </Button>
          <IconButton
            color="secondary"
            shape="round"
            variant="ghost"
            size="medium"
            onclick={onUploadClick}
            title={$t('upload')}
            aria-label={$t('upload')}
            icon={mdiTrayArrowUp}
            class="lg:hidden"
          />
        {/if}

        {#if !authManager.isSharedLink}
          <ViewSwitcherButton />
        {/if}

        {@render buttons?.()}

        {#if !authManager.isSharedLink}
          <IconButton
            shape="round"
            color={privateModeManager.enabled ? 'primary' : 'secondary'}
            variant="ghost"
            size="medium"
            icon={privateModeManager.enabled ? mdiLockOpenVariantOutline : mdiLockOutline}
            onclick={handlePrivateModeToggle}
            title={privateModeManager.enabled ? $t('private_mode_disable') : $t('private_mode_enable')}
            aria-label={privateModeManager.enabled ? $t('private_mode_disable') : $t('private_mode_enable')}
            aria-pressed={privateModeManager.enabled}
            data-testid="private-mode-toggle"
          />
        {/if}

        <ThemeButton />

        <div
          {@attach clickOutside({
            onOutclick: () => (shouldShowNotificationPanel = false),
            onEscape: () => (shouldShowNotificationPanel = false),
          })}
        >
          <div class="relative">
            <IconButton
              shape="round"
              color={hasUnreadNotifications ? 'primary' : 'secondary'}
              variant="ghost"
              size="medium"
              icon={hasUnreadNotifications ? mdiBellBadge : mdiBellOutline}
              onclick={() => (shouldShowNotificationPanel = !shouldShowNotificationPanel)}
              aria-label={$t('notifications')}
            />

            {#if hasUnreadNotifications}
              <div
                class="pointer-events-none absolute top-0 right-1 flex size-5 items-center justify-center rounded-full border bg-primary text-[10px] font-bold text-light"
              >
                {unreadCount}
              </div>
            {/if}
          </div>

          {#if shouldShowNotificationPanel}
            <NotificationPanel />
          {/if}
        </div>

        <ActionButton action={Cast} />

        <div
          {@attach clickOutside({
            onOutclick: () => (shouldShowAccountInfoPanel = false),
            onEscape: () => (shouldShowAccountInfoPanel = false),
          })}
        >
          <button
            type="button"
            class="flex ps-1 sm:ps-2"
            onclick={() => (shouldShowAccountInfoPanel = !shouldShowAccountInfoPanel)}
            title="{authManager.user.name} ({authManager.user.email})"
          >
            {#key authManager.user}
              <UserAvatar user={authManager.user} size="md" noTitle interactive />
            {/key}
          </button>

          {#if shouldShowAccountInfoPanel}
            <AccountInfoPanel onClose={() => (shouldShowAccountInfoPanel = false)} />
          {/if}
        </div>
      </section>
    </div>
  </div>
</nav>
