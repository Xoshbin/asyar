<script lang="ts">
  import { t } from '../../../../services/i18n';
  import clipboardIcon from '../../../../built-in-features/clipboard-history/assets/icon.png';
  import MiniLauncherDemo from './MiniLauncherDemo.svelte';
</script>

<MiniLauncherDemo
  query={t('onboarding.tour.reel_clipboard_query')}
  actionLabel="Paste"
  rows={[
    {
      icon: clipboardIcon,
      title: t('onboarding.tour.reel_clipboard_row1'),
      subtitle: 'Text',
      accessory: '2m ago',
    },
    {
      icon: 'icon:file-text',
      title: t('onboarding.tour.reel_clipboard_row2'),
      subtitle: 'File · ~/Downloads',
      accessory: '14m ago',
    },
  ]}
/>
