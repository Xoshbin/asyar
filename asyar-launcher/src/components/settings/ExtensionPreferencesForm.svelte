<script lang="ts">
  import {
    applicationsCache,
    preloadApplications,
  } from '../../services/application/applicationsCache.svelte';
  import { settingsService } from '../../services/settings/settingsService.svelte';
  import { t } from '../../services/i18n';
  import Input from '../base/Input.svelte';
  import Toggle from '../base/Toggle.svelte';
  import SearchableSelect from '../form/SearchableSelect.svelte';
  import AiModelPreferencePicker from './AiModelPreferencePicker.svelte';
  import SettingsFormRow from './SettingsFormRow.svelte';
  import type { PreferenceDeclaration } from 'asyar-sdk/contracts';

  interface Props {
    preferences: PreferenceDeclaration[];
    values: Record<string, any>;
    errors?: Record<string, string>;
    disabled?: boolean;
    allowEmptyDropdown?: boolean;
    onChange: (name: string, value: any) => void;
  }

  let {
    preferences,
    values = {},
    errors = {},
    disabled = false,
    allowEmptyDropdown = false,
    onChange,
  }: Props = $props();

  function handleValueChange(name: string, value: any) {
    if (disabled) return;
    onChange(name, value);
  }

  function handleText(pref: PreferenceDeclaration, e: Event) {
    handleValueChange(pref.name, (e.target as HTMLInputElement).value);
  }

  function handleNumber(pref: PreferenceDeclaration, e: Event) {
    const raw = (e.target as HTMLInputElement).value;
    handleValueChange(pref.name, raw === '' ? undefined : Number(raw));
  }

  // appPicker fields read the shared app list Settings preloads at startup, so
  // they paint with names right away; the dropdown filters it locally.
  $effect(() => {
    if (!preferences.some((p) => p.type === 'appPicker')) return;
    preloadApplications(settingsService.currentSettings.search?.additionalScanPaths ?? []);
  });
  const appOptions = $derived(
    applicationsCache.apps
      .map((a) => ({ value: a.path, label: a.name }))
      .sort((a, b) => a.label.localeCompare(b.label)),
  );

  /** Lets users type the path of an app outside the scanned folders. */
  function appPathOption(query: string) {
    return /^(\/|[A-Za-z]:[\\/])/.test(query)
      ? { value: query, label: t('settings.extensions.use_app_path', { path: query }) }
      : null;
  }

  /** Keeps a saved app visible even when it is outside the indexed list, and lets users clear it. */
  function appOptionsFor(value: unknown) {
    if (typeof value !== 'string' || !value) {
      return appOptions;
    }
    const clearOption = { value: '', label: t('settings.extensions.clear_app') };
    if (appOptions.some((o) => o.value === value)) {
      return [clearOption, ...appOptions];
    }
    const normalized = value.replace(/[/\\]+$/, '');
    const label = (normalized.split(/[/\\]/).pop() || value).replace(/\.(app|exe)$/i, '');
    return [clearOption, { value, label }, ...appOptions];
  }

  function dropdownValue(pref: PreferenceDeclaration): string {
    const v = values[pref.name];
    if (typeof v === 'string') return v;
    if (typeof pref.default === 'string') return pref.default;
    return allowEmptyDropdown ? '' : (pref.data?.[0]?.value ?? '');
  }

  function dropdownOptions(pref: PreferenceDeclaration) {
    return (pref.data ?? []).map((d) => ({ value: d.value, label: d.title }));
  }
</script>

<div class="extension-preferences-form">
  {#each preferences as pref (pref.name)}
    <SettingsFormRow label={pref.title} description={pref.description ?? ''}>
      <div class="control-wrapper">
        {#if pref.type === 'textfield'}
          <Input
            textIntent="exact"
            value={values[pref.name] ?? ''}
            placeholder={pref.placeholder ?? ''}
            {disabled}
            oninput={(e: Event) => handleText(pref, e)}
          />
        {:else if pref.type === 'password'}
          <Input
            textIntent="exact"
            value={values[pref.name] ?? ''}
            type="password"
            placeholder={pref.placeholder ?? ''}
            {disabled}
            oninput={(e: Event) => handleText(pref, e)}
          />
        {:else if pref.type === 'number'}
          <Input
            textIntent="exact"
            value={values[pref.name] ?? ''}
            type="number"
            placeholder={pref.placeholder ?? ''}
            {disabled}
            oninput={(e: Event) => handleNumber(pref, e)}
          />
        {:else if pref.type === 'checkbox'}
          <Toggle
            checked={!!values[pref.name]}
            {disabled}
            onchange={(e: Event) =>
              handleValueChange(pref.name, (e.target as HTMLInputElement).checked)}
          />
        {:else if pref.type === 'dropdown'}
          {#if pref.data && pref.data.length > 0}
            <SearchableSelect
              value={dropdownValue(pref)}
              options={dropdownOptions(pref)}
              {disabled}
              onchange={(v) => handleValueChange(pref.name, v)}
            />
          {:else}
            <div class="error-inline">{t('settings.extensions.invalid_dropdown')}</div>
          {/if}
        {:else if pref.type === 'aiModel'}
          <AiModelPreferencePicker
            value={values[pref.name]}
            required={!!pref.required}
            placeholder={pref.placeholder}
            {disabled}
            onchange={(v) => handleValueChange(pref.name, v)}
          />
        {:else if pref.type === 'appPicker'}
          <SearchableSelect
            value={values[pref.name] ?? ''}
            options={appOptionsFor(values[pref.name])}
            placeholder={t('settings.extensions.choose_app')}
            customOption={appPathOption}
            {disabled}
            onchange={(v) => handleValueChange(pref.name, v)}
          />
        {:else if pref.type === 'file' || pref.type === 'directory'}
          <Input
            textIntent="exact"
            type="text"
            value={values[pref.name] ?? ''}
            placeholder={pref.type === 'directory' ? 'Directory path' : 'File path'}
            {disabled}
            oninput={(e: Event) => handleText(pref, e)}
          />
        {:else}
          <div class="error-inline">Unknown type: {pref.type}</div>
        {/if}

        {#if errors[pref.name]}
          <div class="error-inline" role="alert">{errors[pref.name]}</div>
        {/if}
      </div>
    </SettingsFormRow>
  {/each}
</div>

<style>
  .extension-preferences-form {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  .control-wrapper {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }

  .error-inline {
    color: var(--accent-danger);
    font-size: 0.75rem;
    font-family: var(--font-ui);
  }
</style>
