import type { Platform } from '@tauri-apps/plugin-os';
import { t } from '../../services/i18n';

/**
 * Pane ids are platform-neutral (`sound`, `displays`, …): they are the
 * dynamic command ids and double as i18n keys under
 * `features.system_settings.panes`, so another platform's table can reuse
 * them with its own `target`.
 */
export interface SettingsPaneSpec {
  id: string;
  /**
   * What the OS opens. macOS: ExtensionKit bundle id of the pane
   * (`/System/Library/ExtensionKit/Extensions/*.appex`). Windows: `ms-settings:` URI.
   */
  target: string;
  icon: string;
}

/**
 * macOS System Settings panes (macOS 13+). Rust opens each through the
 * `x-apple.systempreferences:<target>` URL scheme and only accepts ids
 * listed in `MACOS_SETTINGS_PANE_IDS` (`commands/settings_panes.rs`);
 * panes missing on an older or newer macOS simply open System Settings at
 * its default page.
 */
const MACOS_SETTINGS_PANES: readonly SettingsPaneSpec[] = [
  { id: 'wifi', target: 'com.apple.wifi-settings-extension', icon: 'icon:globe' },
  { id: 'bluetooth', target: 'com.apple.BluetoothSettings', icon: 'icon:activity' },
  { id: 'network', target: 'com.apple.Network-Settings.extension', icon: 'icon:globe' },
  {
    id: 'notifications',
    target: 'com.apple.Notifications-Settings.extension',
    icon: 'icon:info',
  },
  { id: 'sound', target: 'com.apple.Sound-Settings.extension', icon: 'icon:sliders' },
  { id: 'focus', target: 'com.apple.Focus-Settings.extension', icon: 'icon:moon' },
  { id: 'screen_time', target: 'com.apple.Screen-Time-Settings.extension', icon: 'icon:history' },
  { id: 'general', target: 'com.apple.systempreferences.GeneralSettings', icon: 'icon:settings' },
  { id: 'about', target: 'com.apple.SystemProfiler.AboutExtension', icon: 'icon:info' },
  {
    id: 'software_update',
    target: 'com.apple.Software-Update-Settings.extension',
    icon: 'icon:arrow-up-circle',
  },
  { id: 'storage', target: 'com.apple.settings.Storage', icon: 'icon:folder' },
  { id: 'appearance', target: 'com.apple.Appearance-Settings.extension', icon: 'icon:palette' },
  {
    id: 'accessibility',
    target: 'com.apple.Accessibility-Settings.extension',
    icon: 'icon:user',
  },
  {
    id: 'control_center',
    target: 'com.apple.ControlCenter-Settings.extension',
    icon: 'icon:sliders',
  },
  { id: 'siri', target: 'com.apple.Siri-Settings.extension', icon: 'icon:sparkles' },
  { id: 'spotlight', target: 'com.apple.Spotlight-Settings.extension', icon: 'icon:search' },
  {
    id: 'privacy_security',
    target: 'com.apple.settings.PrivacySecurity.extension',
    icon: 'icon:lock',
  },
  { id: 'desktop_dock', target: 'com.apple.Desktop-Settings.extension', icon: 'icon:window' },
  { id: 'displays', target: 'com.apple.Displays-Settings.extension', icon: 'icon:window' },
  { id: 'wallpaper', target: 'com.apple.Wallpaper-Settings.extension', icon: 'icon:image' },
  { id: 'battery', target: 'com.apple.Battery-Settings.extension', icon: 'icon:power' },
  { id: 'lock_screen', target: 'com.apple.Lock-Screen-Settings.extension', icon: 'icon:lock' },
  { id: 'touch_id', target: 'com.apple.Touch-ID-Settings.extension', icon: 'icon:lock' },
  { id: 'users_groups', target: 'com.apple.Users-Groups-Settings.extension', icon: 'icon:user' },
  {
    id: 'internet_accounts',
    target: 'com.apple.Internet-Accounts-Settings.extension',
    icon: 'icon:user',
  },
  { id: 'keyboard', target: 'com.apple.Keyboard-Settings.extension', icon: 'icon:keyboard' },
  { id: 'trackpad', target: 'com.apple.Trackpad-Settings.extension', icon: 'icon:settings' },
  { id: 'mouse', target: 'com.apple.Mouse-Settings.extension', icon: 'icon:settings' },
  {
    id: 'printers_scanners',
    target: 'com.apple.Print-Scan-Settings.extension',
    icon: 'icon:file-text',
  },
  { id: 'date_time', target: 'com.apple.Date-Time-Settings.extension', icon: 'icon:history' },
  {
    id: 'language_region',
    target: 'com.apple.Localization-Settings.extension',
    icon: 'icon:globe',
  },
  { id: 'sharing', target: 'com.apple.Sharing-Settings.extension', icon: 'icon:link' },
  {
    id: 'airdrop_handoff',
    target: 'com.apple.AirDrop-Handoff-Settings.extension',
    icon: 'icon:download',
  },
  { id: 'login_items', target: 'com.apple.LoginItems-Settings.extension', icon: 'icon:power' },
  {
    id: 'time_machine',
    target: 'com.apple.Time-Machine-Settings.extension',
    icon: 'icon:history',
  },
  {
    id: 'startup_disk',
    target: 'com.apple.Startup-Disk-Settings.extension',
    icon: 'icon:folder',
  },
];

/**
 * Windows Settings pages (Windows 10 and 11), from
 * https://learn.microsoft.com/windows/apps/develop/launch/launch-settings.
 * Rust only accepts URIs listed in `WINDOWS_SETTINGS_PANE_URIS`
 * (`commands/settings_panes.rs`). Accessibility has no documented URI for its
 * landing page, so it opens the display page of that section.
 */
const WINDOWS_SETTINGS_PANES: readonly SettingsPaneSpec[] = [
  { id: 'wifi', target: 'ms-settings:network-wifi', icon: 'icon:globe' },
  { id: 'bluetooth', target: 'ms-settings:bluetooth', icon: 'icon:activity' },
  { id: 'network', target: 'ms-settings:network-status', icon: 'icon:globe' },
  { id: 'notifications', target: 'ms-settings:notifications', icon: 'icon:info' },
  { id: 'sound', target: 'ms-settings:sound', icon: 'icon:sliders' },
  { id: 'focus', target: 'ms-settings:quiethours', icon: 'icon:moon' },
  { id: 'about', target: 'ms-settings:about', icon: 'icon:info' },
  { id: 'software_update', target: 'ms-settings:windowsupdate', icon: 'icon:arrow-up-circle' },
  { id: 'storage', target: 'ms-settings:storagesense', icon: 'icon:folder' },
  { id: 'appearance', target: 'ms-settings:personalization', icon: 'icon:palette' },
  { id: 'accessibility', target: 'ms-settings:easeofaccess-display', icon: 'icon:user' },
  { id: 'privacy_security', target: 'ms-settings:privacy', icon: 'icon:lock' },
  { id: 'taskbar', target: 'ms-settings:taskbar', icon: 'icon:window' },
  { id: 'displays', target: 'ms-settings:display', icon: 'icon:window' },
  { id: 'wallpaper', target: 'ms-settings:personalization-background', icon: 'icon:image' },
  { id: 'battery', target: 'ms-settings:powersleep', icon: 'icon:power' },
  { id: 'lock_screen', target: 'ms-settings:lockscreen', icon: 'icon:lock' },
  { id: 'sign_in_options', target: 'ms-settings:signinoptions', icon: 'icon:lock' },
  { id: 'users_groups', target: 'ms-settings:otherusers', icon: 'icon:user' },
  { id: 'internet_accounts', target: 'ms-settings:emailandaccounts', icon: 'icon:user' },
  { id: 'keyboard', target: 'ms-settings:typing', icon: 'icon:keyboard' },
  { id: 'trackpad', target: 'ms-settings:devices-touchpad', icon: 'icon:settings' },
  { id: 'mouse', target: 'ms-settings:mousetouchpad', icon: 'icon:settings' },
  { id: 'printers_scanners', target: 'ms-settings:printers', icon: 'icon:file-text' },
  { id: 'date_time', target: 'ms-settings:dateandtime', icon: 'icon:history' },
  { id: 'language_region', target: 'ms-settings:regionlanguage', icon: 'icon:globe' },
  { id: 'installed_apps', target: 'ms-settings:appsfeatures', icon: 'icon:folder' },
  { id: 'default_apps', target: 'ms-settings:defaultapps', icon: 'icon:settings' },
  { id: 'startup_apps', target: 'ms-settings:startupapps', icon: 'icon:power' },
];

/** The single place that picks the pane table for a platform. */
export function settingsPanesFor(os: Platform): readonly SettingsPaneSpec[] {
  switch (os) {
    case 'macos':
      return MACOS_SETTINGS_PANES;
    case 'windows':
      return WINDOWS_SETTINGS_PANES;
    default:
      return [];
  }
}

export function settingsPaneName(pane: SettingsPaneSpec): string {
  return t(`features.system_settings.panes.${pane.id}`);
}

export function findSettingsPane(os: Platform, id: string): SettingsPaneSpec | undefined {
  return settingsPanesFor(os).find((pane) => pane.id === id);
}
