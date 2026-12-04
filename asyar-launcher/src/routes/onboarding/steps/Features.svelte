<script lang="ts">
  import type { Component } from 'svelte';
  import { fly } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import { Icon } from '../../../components';
  import { toDisplayKeys } from '../../../built-in-features/shortcuts/shortcutFormatter';
  import { settingsService } from '../../../services/settings/settingsService.svelte';
  import { STEP_GLYPHS, STEP_ICONS } from '../stepVisuals';
  import { onboardingNav } from '../onboardingNav.svelte';
  import { t } from '../../../services/i18n';
  import { TOUR_SLIDES, type TourSlideId } from './features/featureTour';
  import { SAMPLE_EXPANSION, SAMPLE_KEYWORD } from './snippetsSetup';
  import ClipboardSlide from './features/ClipboardSlide.svelte';
  import SnippetsSlide from './features/SnippetsSlide.svelte';
  import EmojiSlide from './features/EmojiSlide.svelte';
  import AiSlide from './features/AiSlide.svelte';
  import FilesSlide from './features/FilesSlide.svelte';
  import WindowSlide from './features/WindowSlide.svelte';
  import TypingDemo from './features/TypingDemo.svelte';

  // `real` features live inside the launcher, so their step sends the user to the real thing;
  // the rest act in other apps and get a sandbox to type in.
  const SLIDES: Record<TourSlideId, { wide: boolean; real: boolean; sandbox: Component }> = {
    clipboard: { wide: true, real: true, sandbox: ClipboardSlide },
    snippets: { wide: false, real: false, sandbox: SnippetsSlide },
    emoji: { wide: false, real: false, sandbox: EmojiSlide },
    ai: { wide: true, real: false, sandbox: AiSlide },
    files: { wide: false, real: true, sandbox: FilesSlide },
    window: { wide: true, real: true, sandbox: WindowSlide },
  };

  // null shows the bento grid with every feature animating; an id is that feature's own step.
  let { open = null }: { open?: TourSlideId | null } = $props();

  // shortcut: shows the configured hotkey, on Wayland the compositor binding may differ (see CheatSheet).
  const { modifier, key } = settingsService.currentSettings.shortcut;
  const hotkey = toDisplayKeys(`${modifier}+${key}`).join(' ');

  $effect(() => {
    // Sandboxes take typing, so there only ⌘↵ continues.
    onboardingNav.set({ primaryOnModEnter: !!open && !SLIDES[open].real });
  });

  // A button clicked on the way here keeps focus, so plain Enter would natively click
  // whatever that button says now; in a sandbox only ⌘↵ advances.
  $effect(() => {
    if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
  });
</script>

{#if open}
  {@const Sandbox = SLIDES[open].sandbox}
  {#key open}
    <div class="feature" in:fly={{ x: 24, duration: 280, easing: cubicOut }}>
      <div class="feature__header">
        <h1 class="feature__title">{t(`onboarding.tour.${open}_title`)}</h1>
        <p class="feature__desc">{t(`onboarding.tour.${open}_desc`)}</p>
      </div>
      <div class="feature__stage">
        <Sandbox />
      </div>
      <p class="feature__tip" class:feature__tip--real={SLIDES[open].real}>
        {t(`onboarding.tour.${open}_tip`, { hotkey })}
      </p>
    </div>
  {/key}
{:else}
  <div class="bento-wrap">
    <h1 class="feature__title">{t('onboarding.features_heading')}</h1>
    <div class="bento">
      {#each TOUR_SLIDES as id, i (id)}
        <div class="bento__tile" class:bento__tile--wide={SLIDES[id].wide} style:--i={i}>
          <span class="bento__head">
            {#if STEP_ICONS[id]}
              <img class="bento__icon" src={STEP_ICONS[id]} alt="" />
            {:else}
              <Icon name={STEP_GLYPHS[id] ?? ''} size={14} />
            {/if}
            <span class="bento__name">{t(`onboarding.tour.${id}_title`)}</span>
          </span>
          <span class="bento__demo">
            {#if SLIDES[id].real}
              {@const Demo = SLIDES[id].sandbox}
              <Demo />
            {:else if id === 'snippets'}
              <TypingDemo
                before={`${t('onboarding.tour.snippets_demo_prefix')} ${SAMPLE_KEYWORD}`}
                after={`${t('onboarding.tour.snippets_demo_prefix')} ${SAMPLE_EXPANSION}`}
              />
            {:else if id === 'emoji'}
              <TypingDemo
                before={`${t('onboarding.tour.reel_emoji_text')} :rocket:`}
                after={`${t('onboarding.tour.reel_emoji_text')} 🚀`}
              />
            {:else}
              <TypingDemo
                before={t('onboarding.tour.ai_sample')}
                after={t('onboarding.tour.ai_fixed')}
              />
            {/if}
          </span>
        </div>
      {/each}
    </div>
  </div>
{/if}

<style>
  .feature,
  .bento-wrap {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
  }
  .feature__header {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-2);
    text-align: center;
  }
  .feature__title {
    margin: 0;
    text-align: center;
    font-size: var(--font-size-display);
    font-weight: 600;
    letter-spacing: -0.5px;
    color: var(--text-primary);
  }
  .feature__desc {
    margin: 0;
    max-width: 46ch;
    font-size: var(--font-size-md);
    line-height: 1.5;
    color: var(--text-secondary);
  }
  .feature__stage {
    border: 1px solid var(--separator);
    border-radius: var(--radius-lg);
    background: var(--bg-secondary);
    overflow: hidden;
  }
  .feature__tip {
    margin: 0;
    text-align: center;
    font-size: var(--font-size-sm);
    color: var(--text-tertiary);
  }
  .feature__tip--real {
    font-size: var(--font-size-md);
    font-weight: 600;
    color: var(--text-primary);
  }

  .bento {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: var(--space-3);
  }
  .bento__tile {
    display: flex;
    flex-direction: column;
    min-width: 0;
    padding: 0;
    border: 1px solid var(--separator);
    border-radius: var(--radius-lg);
    background: var(--bg-secondary);
    overflow: hidden;
    animation: tile-in var(--dur-emerge) var(--ease-emerge) both;
    animation-delay: calc(120ms + var(--i) * 60ms);
  }
  .bento__tile--wide {
    grid-column: span 2;
  }
  .bento__head {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-4) 0;
    color: var(--asyar-brand);
  }
  .bento__icon {
    width: 16px;
    height: 16px;
    border-radius: var(--radius-xs);
    object-fit: cover;
    flex-shrink: 0;
  }
  .bento__name {
    flex: 1;
    min-width: 0;
    font-size: var(--font-size-sm);
    font-weight: 600;
    color: var(--text-primary);
  }
  /* Demos are sized for the full stage; tiles show them at 75% so all six fit one screen. */
  .bento__demo {
    --tile-demo-h: calc(var(--font-size-md) * 8.5);
    display: block;
    height: var(--tile-demo-h);
    overflow: hidden;
    pointer-events: none;
  }
  .bento__demo > :global(*) {
    width: calc(100% / 0.75);
    transform: scale(0.75);
    transform-origin: top left;
  }
  .bento__demo :global(.mini-launcher-demo) {
    min-height: 0;
    padding: var(--space-3) var(--space-4);
  }
  .bento__demo :global(.typing-demo) {
    min-height: 0;
  }
  .bento__demo :global(.window-slide) {
    padding: var(--space-2) var(--space-4);
  }
  .bento__demo :global(.window-slide__desk) {
    aspect-ratio: auto;
    height: calc(var(--tile-demo-h) / 0.75 - var(--space-2) * 2);
  }
  @keyframes tile-in {
    from {
      opacity: 0;
      transform: translateY(10px) scale(0.98);
    }
  }
</style>
