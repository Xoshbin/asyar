# Troubleshooting

> Fixes for the most common problems.

## The hotkey doesn't open Asyar

If pressing your global hotkey does nothing:

1. **Check that Asyar is running.** Look for the Asyar icon in the menu bar. If it is not there, open Asyar from your Applications folder.

2. **Verify the hotkey is set.** Open **Settings → Shortcuts** (or **Settings → General → Hotkey**). The recorder should show your current combination. If it is blank, click inside and press your keys again, then save.

3. **Check for conflicts.** Another app may have claimed the same key combination. Open the shortcut recorder — if a conflict warning appears, choose a different combination that is not already in use.

4. **Linux Wayland Shortcut Setup:** On Wayland (GNOME, KDE, Hyprland, Sway), applications cannot intercept global keystrokes in the background. Bind a custom shortcut in your desktop or compositor settings to execute `asyar-summon` (the lightweight ~3.5ms D-Bus summon binary installed alongside `asyar`):
   - **Hyprland:** Add `bind = $mainMod, SPACE, exec, asyar-summon` to `~/.config/hypr/hyprland.conf`.
   - **Omarchy (Hyprland):** Omarchy binds `SUPER + SPACE` to its default app launcher (`omarchy-launch-walker`) out of the box. Override it in your Omarchy bindings config:
     - **Omarchy v4+ (`~/.config/hypr/bindings.lua`):**
       ```lua
       hl.unbind("SUPER + SPACE")
       o.bind("SUPER + SPACE", "Asyar", "asyar-summon")
       ```
     - **Omarchy v3 (`~/.config/hypr/bindings.conf`):**
       ```ini
       unbind = SUPER, SPACE
       bindd = SUPER, SPACE, Asyar, exec, asyar-summon
       ```
   - **Sway:** Add `bindsym $mod+space exec asyar-summon` to `~/.config/sway/config`.
   - **GNOME:** **Settings** → **Keyboard** → **View and Customize Shortcuts** → **Custom Shortcuts** → Add Name `Asyar`, Command `asyar-summon`, and set your shortcut (e.g. `Ctrl+Space`).
   - **KDE Plasma:** **System Settings** → **Shortcuts** → **Custom Shortcuts** / **Command/URL** → set Command to `asyar-summon`.
     Running `asyar-summon` while the app is active toggles the launcher window instantly over D-Bus.

5. **Check macOS Accessibility permission (macOS only).** Although Accessibility is mainly needed for text expansion, Asyar also needs it for reliable global hotkey registration on some macOS versions. Go to **System Settings → Privacy & Security → Accessibility**, find Asyar in the list, and make sure the toggle is on. Relaunch Asyar after granting access.

6. **Windows reserved hotkeys (`Win + S`, `Win + V`, bare `Win` key).** Windows blocks regular apps from taking over built-in shortcuts like `Win + S` or `Win + V`, and Asyar intentionally avoids low-level keyboard hooks. See [Hyper Key and OS-Reserved Hotkeys](./keyboard-shortcuts.md#hyper-key-and-os-reserved-hotkeys) for safe workarounds using PowerToys, Kanata, or AutoHotkey.

7. **Restart Asyar.** Search for "Quit Asyar" inside the launcher (if you can open it another way), or quit via the menu bar / system tray icon and reopen Asyar.

8. **Restart your computer.** Occasionally a fresh login is needed after granting system permissions for the first time.

## Asyar can't see my apps / accessibility

**Apps are missing from search:**

- Asyar scans `/Applications` and `~/Applications` by default. If your apps live somewhere else, go to **Settings → Applications** and click **Add Directory** to add the folder.
- Check that the app's toggle is on in the app list. If you previously disabled an app, its toggle is off.
- Wait a moment after installing a new app — Asyar watches the scan directories and picks up changes automatically, but it can take a few seconds.

**Accessibility permission not granted (macOS only):**

> **Windows and Linux users:** Accessibility permission is a macOS-only requirement. If you are on Windows or Linux and text expansion is not working, skip this section and check that **Settings → Advanced → Text Expansion** is enabled.

On macOS, Asyar needs Accessibility access to paste text snippets and capture selected text. Without it, text expansion and selection-aware AI commands will not work.

1. Open **System Settings → Privacy & Security → Accessibility**.
2. Find Asyar in the list. If it is not there, drag the Asyar app from your Applications folder into the list.
3. Enable the toggle next to Asyar.
4. If Asyar was already in the list but toggled off, toggle it off and back on, then relaunch Asyar.

You can also reach this screen directly from **Settings → General → Re-run onboarding**, which guides you through the accessibility step again.

## Search feels slow

Asyar's search is designed to be instant. If it feels slow:

- **First launch is slower.** On the very first launch Asyar indexes your applications and files. This runs in the background and takes only a few seconds. Subsequent searches are fast.

- **Too many scan directories.** If you added a very large directory (for example, your entire home folder) in **Settings → Applications**, Asyar may be scanning many files. Remove overly broad directories and add only the specific folders you need.

- **Restart Asyar.** Quit using the "Quit Asyar" command and reopen from Applications.

- **Restart your computer.** A full restart can resolve issues where background indexing stalled.

## AI isn't responding

If the AI chip is missing or AI queries return no response:

1. **Check that a provider is configured.** Open **Settings → AI**. If the providers list is empty, click **+ Add provider**, choose a provider (for example, Anthropic or OpenAI), and enter your API key.

2. **Check your API key.** An incorrect or expired API key causes silent failures. Expand the provider row. A saved key shows **Key saved**: click **Replace**, paste the new key, and click **Save**. Then click **Test & Fetch Models** to confirm it works.

3. **Check your network.** AI responses require an internet connection to the provider's API. Make sure your computer is online and not behind a firewall that blocks the provider's domain.

4. **Check the default provider.** In **Settings → AI**, confirm that the star (★) is set next to the provider you want to use. The starred provider powers the `Tab` AI chip.

5. **Check the model selection.** If you recently changed your model and the new model is unavailable on your plan, responses may fail silently. Click the provider row to expand it and pick a model you have access to.

## "This key can't be read anymore"

API keys are stored encrypted on your device, and the encryption key is kept in your OS keychain (on Linux without a keyring, in a file only your user can read). If that keychain entry or file changes, for example after a keychain reset or when your data is moved to a new computer, Asyar can no longer unlock the saved key. It then shows this warning next to the key.

To fix it, enter the key again in **Settings → AI** and click **Save**.

## My API keys are missing

Asyar keeps API keys only on the device where you entered them. They are missing, and you need to enter them again in **Settings → AI**, when:

- you set up Asyar on a **new device**, because keys are never synced;
- you **restored a backup**, because backups never include keys;
- you went back to an **older version** of Asyar, because older versions can't read the encrypted keys.

## Browser bookmarks/history aren't showing

Asyar can search your browser's open tabs, bookmarks, and history, but it requires the Asyar companion extension to be installed in your browser and paired.

1. **Install the companion extension.** Download the Asyar companion for your browser (Chromium-based browsers are currently supported). Install it from your browser's extension page.

2. **Pair the browser.** After installation, the companion sends a pairing request to Asyar. Open **Settings → Browsers** — pending pairing requests appear there. Click **Allow** to approve the connection.

3. **Check the connection status.** Once paired, the browser appears in the paired list with a connection indicator. If it shows as disconnected, try restarting the browser with the companion extension active.

4. **Check that browser search is enabled.** In **Settings → Advanced**, confirm that Extension Search is turned on. Without it, browser results are not shown in the main search.

5. **Re-pair if needed.** If the companion and Asyar lose their connection after an update, revoke the old pairing in **Settings → Browsers → (remove)** and pair again.

## Raycast import skipped some hotkeys or aliases

This is expected in a few specific cases — Asyar tells you the count but not always the reason:

- **Bound to a Raycast command or extension.** Hotkeys and aliases on Raycast's own built-in commands (Clipboard History, Dictionary, File Search, and similar) or on third-party Raycast extensions have no Asyar equivalent, so they cannot be imported.
- **The app isn't installed here.** An app hotkey or alias only imports if Asyar finds that exact application on this computer. If you're setting up a new machine, install the app first, then re-run the import.
- **The alias has unsupported characters.** Asyar aliases must be 1–10 lowercase letters or digits (see [Aliases & Shortcuts](./features/aliases-and-shortcuts.md)). A Raycast alias with symbols, spaces, or uppercase letters is skipped rather than imported broken.

See [Import from Raycast](./features/raycast-import.md) for the full picture of what does and doesn't carry over.

## Raycast import says my password is wrong

- **Use the export password, not your Raycast account password.** This is the password you set (or left blank) in Raycast's **Export Settings & Data** dialog, specific to that one export file.
- **Re-export if you're not sure.** If you no longer remember the export password, go back to Raycast and run **Export Settings & Data** again with a new password (or no password).

## Launcher background is solid on Linux / Wayland

Linux defaults to **100% Window opacity** (solid background) so the launcher stays readable on desktop environments that do not draw blur behind transparent windows.

If your compositor supports window blur (for example **Hyprland**, **SwayFX**, **KDE Plasma**, or X11 with **Picom**):

1. Open **Settings → Appearance**.
2. Lower the **Window opacity** slider (for example, to `65%`).
3. Make sure your compositor has blur rules enabled for the Asyar window if you want a frosted-glass look behind the text.

## Related

- [Getting Started](./getting-started.md)
- [Settings](./settings.md)
- [Import from Raycast](./features/raycast-import.md)
- [FAQ](./faq.md)
