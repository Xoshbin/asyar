<script lang="ts">
  import { t } from '../../../../services/i18n';
  import MiniLauncherDemo from './MiniLauncherDemo.svelte';
</script>

<MiniLauncherDemo
  query={t('onboarding.tour.reel_files_query')}
  actionLabel="Open"
  rows={[
    {
      icon: 'icon:file-text',
      title: t('onboarding.tour.reel_files_row1'),
      subtitle: '~/Documents',
      accessory: 'Spreadsheet',
    },
    {
      icon: 'icon:folder',
      title: t('onboarding.tour.reel_files_row2'),
      subtitle: '~/Documents/Finance',
      accessory: 'Folder',
    },
  ]}
/>
