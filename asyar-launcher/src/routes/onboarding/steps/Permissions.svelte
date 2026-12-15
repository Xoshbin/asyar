<script lang="ts">
  import { t } from '../../../services/i18n';
  import { onboardingNav } from '../onboardingNav.svelte';
  import AccessibilityGate from './AccessibilityGate.svelte';

  $effect(() => {
    onboardingNav.set({});
  });
</script>

<div class="permissions">
  <h1 class="permissions__title">{t('onboarding.permissions_title')}</h1>
  <p class="permissions__desc">{t('onboarding.permissions_desc')}</p>
  <AccessibilityGate />
</div>

<style>
  .permissions {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    max-width: 46ch;
    margin: 0 auto;
    text-align: center;
  }
  .permissions__title {
    margin: 0;
    font-size: var(--font-size-display);
    font-weight: 600;
    letter-spacing: -0.5px;
    color: var(--text-primary);
  }
  .permissions__desc {
    margin: 0;
    font-size: var(--font-size-md);
    line-height: 1.5;
    color: var(--text-secondary);
  }
</style>
