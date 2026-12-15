<script lang="ts">
  import Icon from '../base/Icon.svelte';

  // `glyph: null` is the Welcome hero: the app logo, larger.
  let { glyph, iconSrc = null }: { glyph: string | null; iconSrc?: string | null } = $props();
</script>

<div class="stage" class:stage--hero={glyph === null} aria-hidden="true">
  {#if glyph === null}
    <img class="stage__logo" src="/app-icon.png" alt="" />
  {:else if iconSrc}
    <img class="stage__feature-icon" src={iconSrc} alt="" />
  {:else}
    <div class="stage__tile"><Icon name={glyph} size={26} strokeWidth={1.75} /></div>
  {/if}
</div>

<style>
  .stage {
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    margin: 0 auto;
  }
  .stage--hero {
    width: 96px;
    height: 96px;
  }
  .stage__tile {
    display: grid;
    place-items: center;
    width: 100%;
    height: 100%;
    border-radius: 28%;
    color: var(--asyar-brand);
    background: var(--bg-secondary);
    border: 1px solid var(--separator);
  }
  .stage__feature-icon {
    width: 100%;
    height: 100%;
    border-radius: 24%;
    object-fit: cover;
    pointer-events: none;
    box-shadow: var(--shadow-md);
  }
  .stage__logo {
    width: 100%;
    height: 100%;
    pointer-events: none;
  }
</style>
