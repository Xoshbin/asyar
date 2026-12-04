<script lang="ts">
  import { t } from '../../../../services/i18n';
  import MiniLauncherDemo from './MiniLauncherDemo.svelte';
</script>

<MiniLauncherDemo
  query={t('onboarding.tour.reel_clipboard_query')}
  rows={[
    { icon: 'icon:clipboard', title: t('onboarding.tour.reel_clipboard_row1') },
    { icon: 'icon:clipboard', title: t('onboarding.tour.reel_clipboard_row2') },
  ]}
/>
