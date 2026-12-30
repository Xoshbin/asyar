---
name: design-language
description: Use when building, modifying, or fixing any frontend UI in the Asyar launcher — new components, new views, layout changes, styling decisions, new built-in features, visual bug fixes, and anything in settings or onboarding. Answers "what do I use here?" for fonts, colour, typography, spacing, motion, components, and layout.
---

# Asyar Design Language — Measure

This file answers one question: **given what you are building, what do you use?**

Every table below is a lookup. Find your row, use what it says. If your case
is not in a table, the answer is at the bottom under
[When nothing fits](#when-nothing-fits) — it is never "invent something".

The reasoning behind all of this lives in
[`docs/reference/design-system/design-language.md`](../../../docs/reference/design-system/design-language.md).
Read that once. Work from this.

**`pnpm check:design` enforces the mechanical half and runs in CI.** If it
passes, you have not broken the system; it does not mean your UI is good. The
judgement calls are the tables.

---

## The thesis, in one paragraph

> **Every value in Asyar is measured, not chosen.**

Asyar is 750 × 480, of which 384px is content, and it is on screen for two to
six seconds. Nothing in it has room to be arbitrary. A value is either derived
from a constraint — a window dimension, a contrast ratio, a scale step, a count
of rows that must fit — or it is a guess, and this is a system that does not
ship guesses. Four principles, in priority order, and every table below is one
of them made operational:

1. **Derived, Not Chosen** — every value traces to a measurement or a scale
   step. "It looked right" is not a derivation.
2. **Subtract First** — borders, fills, shadows and animations start at zero
   and have to be argued in. Remove it and look; if nothing is lost, it was
   decoration.
3. **One Candidate** — exactly one element is the thing `⏎` will act on, and
   nothing else may compete for the eye.
4. **Every Affordance Names Its Key** — if it can be done, its key is visible.

When two rules below seem to conflict, the principle wins, and **the
lower-numbered principle wins over the higher.**

**Restraint is the position here, not a fallback applied when nothing better
comes to mind.** If you are about to make something look more designed, that is
the moment Principle II applies, not an exception to it.

---

## The 30-second version

| You need                        | You use                                                                                                        |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Any UI element                  | A component from `src/components/index.ts` — read the barrel first                                             |
| Any colour                      | A `var(--…)` token. Never a hex, `rgb()`, `white`, or a Tailwind colour                                        |
| Any accent **as text/icon**     | `var(--accent-*)` — the voice ramp                                                                             |
| Any accent **as a fill**        | `var(--accent-*-fill)` — the ground ramp. See [§2](#2-colour)                                                  |
| Any text size or weight         | A `.text-*` class, or `var(--font-size-*)`                                                                     |
| Any letter-spacing              | `var(--tracking-*)` — never a raw `em`                                                                         |
| Any padding/margin/gap          | `var(--space-*)` — the gap between things                                                                      |
| Any width/height/icon size      | `var(--size-*)` — the thing itself. See [§5](#5-space-and-size--which-measurement-where)                       |
| A shell metric                  | `--shell-header-h` · `--shell-footer-h` · `--shell-row-h`                                                      |
| Any corner                      | `var(--radius-*)`                                                                                              |
| Any duration                    | `var(--dur-*)`                                                                                                 |
| Any easing                      | `var(--ease-*)`                                                                                                |
| Any stacking                    | `var(--z-*)`                                                                                                   |
| A selected row                  | Let `.list-row.selected` / `.selected-result` do it — do not restyle it                                        |
| A hint (an offer, not a result) | A list row with `variant: HINT_VARIANT` and `icon: HINT_ICON` — see [Hints](#hints--the-one-look-for-an-offer) |
| A scrolling container           | Add `.custom-scrollbar`                                                                                        |
| Something that does not exist   | Build a reusable component in `src/components/`, export it from the barrel                                     |

Never write a `var(--token, fallback)`. Every token is always defined, so a
fallback can only ever hide a typo — that is exactly how a whole subsystem in
this app once ended up running on invented token names nobody noticed.

---

## 1. Fonts — which font, where

Two faces. There is no third.

| Where                                                                               | Token              | Renders as     |
| ----------------------------------------------------------------------------------- | ------------------ | -------------- |
| All UI text — labels, titles, body, buttons, menus, settings, onboarding            | `var(--font-ui)`   | Satoshi        |
| Code, JSON, file paths, IDs, hashes, shortcuts, timestamps, anything column-aligned | `var(--font-mono)` | JetBrains Mono |

- `--font-ui` is applied globally to `*`. You only name it explicitly inside a
  component that also sets `font-family` for another reason.
- **Satoshi renders on every platform, macOS included.** There is deliberately
  no per-platform override. Asyar used to fall back to San Francisco on macOS;
  that gave the app no typographic identity on its primary platform. Do not
  reintroduce it.
- Reach for mono when characters need to line up or be read individually. A
  duration, a count, or a version number in prose stays in `--font-ui`; the
  same value in a table column goes mono. `.text-mono` already carries
  `tabular-nums`.

### Tracking

| Token                | Where                                     |
| -------------------- | ----------------------------------------- |
| `--tracking-display` | Page titles — the largest type in the app |
| `--tracking-tight`   | The command line, section headings        |
| `--tracking-normal`  | All body, label and caption text          |
| `--tracking-wide`    | Uppercase group labels only               |

Never write a raw `letter-spacing: -0.02em`. The `.text-*` classes already
carry the right value, which is the main reason to use them.

---

## 2. Colour

### The one rule people get wrong

> **A colour that fills cannot also be the colour that speaks.**

There are two accent ramps, and picking the wrong one is a contrast bug that
looks fine to you and is unreadable to someone else.

| Ramp           | Token             | Use for                                                               |
| -------------- | ----------------- | --------------------------------------------------------------------- |
| **The voice**  | `--accent-*`      | Text, icons, strokes, focus rings, borders, and the source for a tint |
| **The ground** | `--accent-*-fill` | The background of a filled surface that carries `--text-on-accent`    |

The test is mechanical: **does this surface have `--text-on-accent` (or
`--control-knob`) on top of it?** Yes → `-fill`. No → the voice.

```css
/* A filled button, a checked checkbox, a user chat bubble, a coloured tile */
background: var(--accent-primary-fill);
color: var(--text-on-accent);

/* A status dot, a meter bar, a progress fill, a left accent seam — no text */
background: var(--accent-primary);

/* An accent-coloured label, a link, an icon */
color: var(--accent-primary);
```

`check:design` fails the build on a voice token used as a background in the
same rule as `--text-on-accent` (`voice-as-fill`). It cannot catch the inverse,
so: **never use a `-fill` token as a text colour** — it is too dark to read on
an Asyar surface.

### Surfaces, from back to front

| Token              | Use for                                                      |
| ------------------ | ------------------------------------------------------------ |
| `--bg-primary`     | The window background. You rarely set this yourself          |
| `--bg-secondary`   | Cards, sidebars, panels — anything sitting on the window     |
| `--bg-tertiary`    | Inputs, wells, and subtle insets inside a card               |
| `--bg-hover`       | Hover on any interactive row, button, or tile                |
| `--bg-selected`    | The selected row — the only surface token carrying chroma    |
| `--bg-popup`       | Opaque popups and menus                                      |
| `--surface-canvas` | Only where external HTML assumes a white page (URL previews) |

**The `.settings-page` surface hierarchy differs from the launcher.** The
launcher shell floats over the desktop with a translucent `--bg-primary`.
`.settings-page` is a persistent desktop window: cards (`SettingsCard`,
`ExtensionTable`, `ExtensionDetailPanel`) sit on `--bg-tertiary` (`#ffffff` in
Light Mode) with `--radius-lg` (`10px`), over a soft neutral canvas
(`--bg-primary: rgb(245, 245, 247)`) and sidebar
(`--bg-secondary: rgb(236, 236, 240)`). Rows inside a card are separated by
inset `--separator` hairlines (`left: var(--space-5); right: var(--space-5)`).

Never set an opaque background on the root container — platform overrides
(macOS transparency, Windows Acrylic, Linux solid-by-default `--surface-alpha`) handle that automatically.
**Elevation is a scalar, not a stack:** a popup opened from a card is still
one popup, not a card plus a popup. If you want a fourth level, what you
actually want is `--scrim` to push the thing beneath it back.

### Text

| Token              | Use for                                         |
| ------------------ | ----------------------------------------------- |
| `--text-primary`   | Headings, labels, the content the user came for |
| `--text-secondary` | Subtitles, metadata, supporting detail          |
| `--text-tertiary`  | Placeholders, hints, disabled text, timestamps  |
| `--text-on-accent` | Text or icons on any `--accent-*-fill` surface  |

Three tiers. If you want a fourth, you want a different layout.

### Colour is never the only channel

**Every state must be legible with all hue removed.** Simulated for
deuteranopia (~6% of men) the three state colours collapse toward the same
olive — success against danger sits at a luminance ratio of 1.23. No contrast
tuning fixes that, because the problem is hue discrimination.

So a state colour is an accelerant on top of a shape, an icon, or a word, never
the sole carrier. A status indicator needs a label or an adjacent word; a
severity needs an icon with a different silhouette. `Badge` is fine — it carries
text. A bare coloured dot is not.

Review test: **screenshot it, desaturate it, and see if you can still read the
state.**

### Semantic state

| Token              | Means                                                                        |
| ------------------ | ---------------------------------------------------------------------------- |
| `--accent-primary` | Primary action, focus, selection, links                                      |
| `--accent-success` | Succeeded, healthy, connected                                                |
| `--accent-warning` | Needs attention, degraded, in progress                                       |
| `--accent-danger`  | Destructive action, error, failed                                            |
| `--asyar-brand`    | Asyar's identity. The same blue as the accent — one identity colour, not two |

For a **tinted background** in a state colour, mix it rather than inventing a
second token — this is the house formula, and it uses the voice ramp for both
the tint and the text so they always agree:

```css
background: color-mix(in srgb, var(--accent-danger) 12%, transparent);
color: var(--accent-danger);
```

### Lines and edges

| Token            | Use for                                                              |
| ---------------- | -------------------------------------------------------------------- |
| `--border-color` | The border of an interactive element                                 |
| `--separator`    | List dividers, section rules, subtle outlines                        |
| `--divider-soft` | The faintest hairline (split-view handle)                            |
| `--rim-light`    | Edge highlight, inside a shadow or gradient — see [§4](#4-elevation) |
| `--rim-shade`    | Edge shade, same                                                     |

**Prefer alignment to a border.** Two things sharing a left edge already read
as one column; a border on top of that is a line the layout has already drawn
(Principle II). The launcher shell follows this: **there is no divider under
the search header and none above the bottom bar.** The glass surface flows
from one to the next, and the spacing does the separating. Do not reintroduce
a hairline there to "tidy" a view. Use a real border when the job is "this is an interactive
control with an outline".

### Code colour

Only for rendered code and structured data. The Prism markdown theme and
`JsonTree` both read from these, so a snippet looks the same everywhere.

`--syntax-comment` · `--syntax-keyword` · `--syntax-string` · `--syntax-number` · `--syntax-function`

### Everything else

`--scrim` / `--scrim-opaque` for modal backdrops · `--control-knob` for the
Toggle knob · `--shadow-color` inside shadows only · `--kbd-rim` and `--kbd-border` for key chips (the rim is the inset glow, the border is the outline).

---

## 3. Typography — which class, where

Use the class. Only drop to raw `var(--font-size-*)` inside a component that
needs a size the classes do not cover.

| Where you are                                      | Class                                   |
| -------------------------------------------------- | --------------------------------------- |
| The title of a settings page or a full-screen view | `.text-page-title`                      |
| A section heading inside a page                    | `.text-section`                         |
| A group label above a settings card                | `.section-header` (in `.settings-page`) |
| A group label in the root launcher list            | `.section-header.root-section`          |
| The name of a list item, card, or result           | `.text-title`                           |
| A paragraph of running text                        | `.text-body`                            |
| The label on a form field or setting               | `.text-label`                           |
| The second line under a list-item title            | `.text-subtitle`                        |
| A hint, a timestamp, a caption                     | `.text-caption`                         |
| Code, a path, an ID                                | `.text-mono`                            |

`.section-header` has two contexts:

- **Launcher list** — `.section-header.root-section` is `12px`, sentence case,
  weight `500`, `--text-secondary`.
- **`.settings-page`** — `.section-header` is sentence case, `13px`
  (`--font-size-md`), `font-weight: 600`, `--text-primary`. It aligns flush with
  the card's left edge (`padding: var(--space-2) var(--space-0-5) var(--space-1-5)`)
  and sits tightly (`6px`) above the card that follows it.

Weight rules: **500 (`font-medium`) is the heaviest weight for body and label
text.** 600 (`font-semibold`) is for headings and the command line. **700 does
not appear in the product** — at display sizes with display tracking, 600 is
already maximally emphatic and 700 reads as shouting. Never `font-bold`.

**The command line is the largest text in the app and nothing may match it.**
If you are adding something at `--font-size-2xl` or above outside
`SearchHeader`, you are competing with the query. Don't.

---

## 4. Elevation

> **Every drop shadow casts straight down.** Every shadow is `0 Ypx`.

Height comes from blur radius and negative spread, never from sliding the
shadow sideways. This is consistency, not physics: shadows that disagree about
their direction read as a rendering mistake, and the scale is easier to reason
about when height is the only variable. It binds drop shadows — an inset
`box-shadow` used to draw an edge is a drawing primitive, not a cast.

| Token                     | For                                    |
| ------------------------- | -------------------------------------- |
| `--shadow-xs` … `-xl`     | Lift, in five steps                    |
| `--shadow-popup`          | Menus                                  |
| `--shadow-launcher-popup` | The launcher's floating surfaces       |
| `--shadow-focus`          | Focus rings (applied globally already) |

`--rim-light` / `--rim-shade` are ingredients inside `--shadow-launcher-popup`
and the filled-button gradients. There are no `.rim` / `.rim-all` utility
classes — they existed, had zero call sites, and were removed.

**Radius** — `--radius-xs` (4) · `sm` (6) · `md` (8) · `lg` (10) · `xl` (12) ·
`popup` (20) · `full`. Small controls take `sm`, cards take `md`, modals take
`xl`, floating launcher surfaces take `popup`.

**Stacking** — never a bare number:

| Token          | Value | For                                                 |
| -------------- | ----- | --------------------------------------------------- |
| `--z-base`     | 1     | Stacking inside one card or row                     |
| `--z-raised`   | 10    | An icon or handle over its own container            |
| `--z-footer`   | 40    | The launcher bottom bars                            |
| `--z-dropdown` | 50    | A list anchored to a field or row                   |
| `--z-floating` | 60    | Toasts, search accessories — above dropdowns        |
| `--z-header`   | 100   | The launcher search header                          |
| `--z-overlay`  | 200   | Prompts, banners, the extension inspector           |
| `--z-portal`   | 9999  | A fixed popup escaping an `overflow: hidden` parent |

`Modal` uses native `<dialog>`, which renders in the browser's top layer and is
above all of these regardless of z-index. You never need to out-number a modal.

---

## 5. Space and size — which measurement, where

**Space is the gap between objects. Size is the object.** Two scales, and
reaching into the wrong one is how `--space-*` ended up with values like 11px
and 23px — those were an icon tile and a spinner, not rhythm.

| You are setting                           | You use          |
| ----------------------------------------- | ---------------- |
| padding, margin, gap, inset               | `var(--space-*)` |
| width, height, an icon, a tile, an avatar | `var(--size-*)`  |

### Space — a 2px grid

`var(--space-N)`, from `--space-0-5` (2px) to `--space-11` (48px). Whole steps
only:

`2 · 4 · 6 · 8 · 10 · 12 · 16 · 20 · 24 · 32 · 40 · 48`

**Four tokens are deprecated. Do not add new uses of them** — they are the only
off-grid values in the system, and they exist because sizes had no scale:

| Deprecated    | Value | Use instead                                    |
| ------------- | ----- | ---------------------------------------------- |
| `--space-1-5` | 5px   | `--space-1` or `--space-2`                     |
| `--space-2-5` | 11px  | `--space-4` or `--space-5`                     |
| `--space-5-5` | 13px  | `--space-5` or `--space-6`                     |
| `--space-7-5` | 23px  | `--space-8`, or `--size-lg` if it is an object |

### Size — a 4px grid

| Token        | Value | Canonical use                             |
| ------------ | ----- | ----------------------------------------- |
| `--size-xs`  | 12px  | A glyph inside a dense chip or badge      |
| `--size-sm`  | 16px  | The default inline icon, beside body text |
| `--size-md`  | 20px  | A key chip, a small pill, a status pip    |
| `--size-lg`  | 24px  | The icon tile in a result row             |
| `--size-xl`  | 32px  | An extension avatar, a settings row icon  |
| `--size-2xl` | 48px  | An empty-state or onboarding glyph        |
| `--size-3xl` | 64px  | The largest object in the product         |

The names are t-shirt, not role, so pick by value and use the canonical column
as a guide. `--size-lg` on a spinner is fine; it is 24px, not "a tile".

### Launcher-density metrics

The launcher's rows are denser than the 4px size scale allows, so three
metrics sit deliberately off it. Each carries a `design-ok` comment at its
definition; do not spread them beyond the places listed.

| Metric     | Value | Where                                      |
| ---------- | ----- | ------------------------------------------ |
| Row icon   | 22px  | The icon tile / image in `LauncherListRow` |
| Key cap    | 18px  | `KeyboardHint` — height and minimum width  |
| Alias chip | 18px  | The `f` / `cl` pill after a row title      |

The row icon column is also the **alignment column**: the search header's
leading slot is the same 22px wide, so the query text starts on the same x as
every row title below it.

### The visible-row fit — do not break this by accident

The launcher's content area is 384px and the list insets it by `--space-3` top
and bottom, leaving 368px. Rows are `var(--shell-row-h)` (38px) and **touch**
(no gap), so nine full rows take 342px and the tenth row peeks in below them.
That peek is intentional: it tells the user the list scrolls.

- The row height is `var(--shell-row-h)`. Changing it changes how much of
  Asyar is visible at once, and where the tenth row is cut.
- Rows have no separation. Spacing between groups comes from the section
  header's own top padding (`--space-4`), not from a gap between rows.
- Never hardcode `56px`, `40px`, `38px` or `384px`. Use `--shell-header-h`,
  `--shell-footer-h`, `--shell-row-h`, or `calc()` off them.

### Density — how fast is this read?

The tokens are identical across all five surfaces; the rhythm is not.

| Surface        | Rhythm                                              | Read at                          |
| -------------- | --------------------------------------------------- | -------------------------------- |
| **Launcher**   | `--space-2` / `--space-3` inside a row              | A glance. Density is the feature |
| **Settings**   | `--space-5` / `--space-6` between rows and sections | Deliberately, with a pointer     |
| **Onboarding** | `--space-7`+ between blocks                         | Once, slowly. One idea per stage |

If you are unsure how much space to use, the question is not "what looks right"
but **"how fast is this read?"**

Pointer targets: the launcher's 38px row is below the 44px guideline, which is
an accepted trade for showing nine results and a peek of the tenth on a keyboard-first surface. Nothing
that is _not_ keyboard-first gets that excuse — Settings and onboarding use the
roomier density above.

---

## 6. Motion

Four durations, four curves. Every animation is one of each. **There is no
fifth of either** — adding one is a change to the design language, not to your
component.

| Duration        | Use for                                  |
| --------------- | ---------------------------------------- |
| `--dur-instant` | Colour/opacity landing under the pointer |
| `--dur-quick`   | A state change the user caused directly  |
| `--dur-travel`  | A panel sliding                          |
| `--dur-emerge`  | A sheet opening                          |

| Curve           | Use for                                              |
| --------------- | ---------------------------------------------------- |
| `--ease-travel` | The default. Almost everything.                      |
| `--ease-emerge` | Something arriving                                   |
| `--ease-recede` | Something leaving                                    |
| `--ease-settle` | **Scale only.** The only curve allowed to overshoot. |

Rules that are not negotiable:

- **Arrival and departure use different curves.** One curve for both is the
  fastest way to make an interface feel cheap.
- **`--ease-settle` may only be applied to `scale`.** Overshoot on position
  reads as sloppy; on opacity it is incoherent.
- **Before adding any animation, ask: if this were removed, would the user be
  confused about what happened?** If no, don't add it.
- Reduced motion is handled globally in `style.css`. You do not need a
  `prefers-reduced-motion` block unless your component animates via JS.

**Two animations are specifically not wanted.** Both are the obvious thing to
reach for, and both fail the test above:

- **The selection travelling between rows.** Selection snaps. The user pressed
  `↓`; nobody is confused about where the highlight went.
- **The launcher animating on summon or dismiss.** The window appears. An
  arrival animation delays the first usable moment on the one surface whose
  whole promise is being already there.

`--transition-fast/normal/smooth/slow` still exist and still work; they are
shorthands over the tokens above. New code should pair a duration with a curve
directly.

---

## 7. Voice — how it reads

Asyar is mostly words, and it writes the way an instrument reports: flatly, in
the user's terms, without personality.

| Rule                                | Do                                              | Not                           |
| ----------------------------------- | ----------------------------------------------- | ----------------------------- |
| Sentence case, always               | "Copy to clipboard"                             | "Copy To Clipboard"           |
| A control names its result          | "Publish" → toast "Published"                   | "OK" · "Submit"               |
| Name what the user recognises       | "Notifications"                                 | "Webhook config"              |
| Errors say what broke and what next | "Extension failed to load — check the manifest" | "An error occurred"           |
| No apology, no exclamation          | "Nothing matched 'xyz'"                         | "Sorry! Nothing found!"       |
| Second person, active               | "Choose a shortcut"                             | "A shortcut should be chosen" |

- **A result is named, never described.** Title = what it is called. Subtitle =
  where it lives or what it does. Neither is a sentence.
- **Truncate at the end**, except file paths, where the middle goes.
- Fixed terms, not synonyms: a **command** is declared by an extension; an
  **action** is what you can do to a selected result; a **result** is a row; an
  **extension** ships them.

---

## 8. Components — which component, where

**Read `src/components/index.ts` before deciding anything does not exist.** It
exports every component in the app except `ConfirmDialog` and the extension
inspector's internals, both documented at the bottom of that file. The checker
fails the build if a component is missing from it, so the barrel is trustworthy
— treat it as the catalogue.

### By what you are building

| You are building                       | Use                                                    |
| -------------------------------------- | ------------------------------------------------------ |
| A button                               | `Button` — never a styled `<button>`                   |
| An icon-only button                    | `IconButton`                                           |
| A button in the launcher's bottom bar  | `BottomBarButton`                                      |
| A text field                           | `Input` · multi-line: `Textarea`                       |
| A dropdown of fixed options            | `Select`                                               |
| An on/off setting that applies at once | `Toggle` · batch checklist / form submit: `Checkbox`   |
| Two-to-four exclusive options, inline  | `SegmentedControl`                                     |
| Top-level navigation between views     | `TabGroup` (`pills` or `sidebar`)                      |
| A keyboard shortcut, displayed         | `KeyboardHint`                                         |
| A keyboard shortcut, being recorded    | `ShortcutRecorder`                                     |
| A status word (`ready`, `failed`)      | `Badge` — variants default/success/warning/danger/info |
| A status dot                           | `StatusDot`                                            |
| A progress or capacity bar             | `MeterBar`                                             |
| A single headline number               | `StatTile`                                             |
| A busy indicator                       | `Spinner` (`inline` beside text, `md` standalone)      |
| An icon                                | `Icon` · in a sized container: `IconBox`               |
| An extension's avatar                  | `ExtensionAvatar`                                      |

| You are building                              | Use                                                         |
| --------------------------------------------- | ----------------------------------------------------------- |
| **Any** dialog                                | `Modal`                                                     |
| A yes/no confirmation                         | Queue it through `DialogHost`                               |
| A destructive confirmation                    | Same, with the `danger` variant                             |
| A row in a list                               | `ListItem`                                                  |
| A hint in the launcher list                   | A result with `variant: 'hint'` — never a custom-styled row |
| A long, scrolling result list                 | `ResultsList` (virtualised)                                 |
| A list with group headers                     | `SectionedResultsList`                                      |
| A resizable two-pane layout                   | `SplitView`                                                 |
| A master/detail page with its own empty state | `SplitListDetail`                                           |
| A card                                        | `Card`                                                      |
| A page header with a back button              | `AppBar`                                                    |
| Key-value metadata inspector in a detail pane | `MetadataList`                                              |
| A ⌘K-style action menu                        | `ActionListPopup`                                           |

| You are building                              | Use                                                                                     |
| --------------------------------------------- | --------------------------------------------------------------------------------------- |
| "There is nothing here"                       | `EmptyState`                                                                            |
| …inside a panel that is part of a fuller view | `EmptyState` with `compact`                                                             |
| …that doubles as "add the first one"          | `EmptyState` with `compact bordered` + a `Button`                                       |
| "This is loading"                             | `LoadingState`                                                                          |
| "This failed"                                 | `ErrorState` · inside a form: `InlineError`                                             |
| A non-blocking caution                        | `WarningBanner`                                                                         |
| A transient confirmation                      | Publish via `feedbackService` — `ToastHost` is already mounted and must not be imported |

| You are building                                  | Use                                                                    |
| ------------------------------------------------- | ---------------------------------------------------------------------- |
| The settings window navigation shell              | `SettingsSidebar` + `SettingsDrillHeader`                              |
| A grouped card of settings rows                   | `.section-header` + `SettingsCard` + `SettingsRow`                     |
| One setting with a label and a control            | `SettingsRow` · in a multi-field form: `SettingsFormRow`               |
| Built-in Features or Extensions table             | `ExtensionTable` (`scope="built-in"` or `"third-party"`)               |
| Drill-down detail page for a feature or extension | `ExtensionDrillView` + `ExtensionDetailPanel` + `ExtensionCommandRows` |
| A set of radio choices in settings                | `SettingsRadioGroup`                                                   |
| A numeric slider in settings                      | `SettingsRangeSlider`                                                  |
| A labelled form field with hint and error         | `FormField`                                                            |
| An onboarding step                                | `OnboardingStage` + `GuidanceStep`                                     |
| Onboarding progress                               | `StepProgress`                                                         |
| A "try it now" box in onboarding                  | `TestBox`                                                              |

**`Toggle` vs `Checkbox`.**

- **`Toggle`** (`32px × 18px` desktop switch): any boolean setting that **takes
  effect immediately** when flipped — startup preferences, enabling a Built-in
  Feature, Extension or Application, boolean extension preferences. Never
  lock or `disabled` a `<Toggle>` while its async save is in flight: mutate
  state optimistically and roll back only on error.
- **`Checkbox`**: only for **multi-select batch checklists**, where the user
  picks several items and then clicks a separate action button (e.g. the
  _Export backup_ categories), or inside a form/dialog that needs an explicit
  submit.

If two components look like they both fit, pick the more specific one.

### Built-in Feature & Extension Icon Standards (Squircle Assets)

Built-in features and extensions provide custom 512×512 icons (`assets/icon.svg` and `assets/icon.png`) rendered as squircle tiles across the launcher and Settings.

1. **Flat Solid Background Colors**:
   - Use bold, vibrant solid colors (e.g., `#0D9488` Teal, `#F59E0B` Amber, `#4F46E5` Indigo, `#E11D48` Crimson, `#7C3AED` Purple, `#334155` Slate).
   - **Never use multi-stop gradients with dark/muddy falloffs** or milky radial top-sheens (`opacity: 0.2–0.3`). Gradients destroy edge definition on dark launcher backgrounds and wash out small-scale contrast.
   - Use a 2px subtle specular rim stroke (`linearGradient` from `#FFFFFF` 40% to `#000000` 15%) for crisp boundary definition across both dark and light modes.
2. **~19% Optical Margin Sweet-Spot**:
   - The primary glyph must cover **~62%–65% of the squircle width** (`~276px` inside a `448px` viewBox `32 32 448 448`, leaving `~86px` or `~19%` outer padding).
   - Avoid cramped glyphs (>75% coverage hugging the rim) and floating tiny glyphs (<50% coverage).
3. **Single-Container Discipline**:
   - The squircle tile is already the container. Never place an inner rounded container (such as a 3D keycap box or nested squircle) inside the tile. The primary glyph (e.g., the `⌘` Command symbol, calculator body, or gear) sits directly on the tile surface.
4. **Micro-Scale Legibility (24px–32px Threshold)**:
   - When drawing documents, clipboards, or cards with text lines, foreground content on pure white paper (`#FFFFFF`) MUST use dark slate tones (`#0F172A`, `#1E293B`, `#334155`, `#475569`).
   - Never use pale pastel grays (`#CBD5E1` or lighter) for lines or clamps — subpixel antialiasing turns them into invisible smudges at launcher row scale.
   - Use distinct silhouettes (e.g., dark obsidian clamps, multi-type category pills) to anchor the object's metaphor.
5. **Full-Fidelity Headless Browser Rasterization**:
   - macOS CLI `sips` (Apple ImageIO) **silently strips and discards all SVG `<filter>` tags** (`<feDropShadow>`, `<feGaussianBlur>`, glow merges).
   - All `icon.png` rasterization MUST be performed using a headless browser engine (such as headless Google Chrome/Blink) to ensure drop shadows, physical depth, and radiant glow auras render accurately into the PNG.

---

## 9. Layout

### The launcher shell

```
┌───────────────────────────────────┐
│  SearchHeader   .search-header    │  fixed, --shell-header-h, --z-header
├───────────────────────────────────┤
│                                   │
│  .shell-content custom-scrollbar  │  fixed between the two bars, scrolls
│                                   │
├───────────────────────────────────┤
│  BottomActionBar                  │  fixed, --shell-footer-h, --z-footer
└───────────────────────────────────┘
```

- The header and footer are **already mounted** by `routes/+page.svelte`. A
  view renders into the content area only.
- The diagram's `├───┤` rules mark where the bars end, not lines that are
  drawn: neither bar has a border (see [Lines and edges](#lines-and-edges)).
- **Never add a second fixed header or footer inside a view.**
- Never hardcode `56px` or `40px`. Use `--shell-header-h` /
  `--shell-footer-h`, or `calc()` off them, so the five places that depend on
  those heights stay in agreement.
- For a master/detail view inside the content area, use `SplitListDetail` (or
  `SplitView` for a plain resizable split) — not a hand-rolled flex layout.

### Launcher row anatomy

Left to right, a root-list row is:

| Slot        | What it holds                                                 |
| ----------- | ------------------------------------------------------------- |
| Icon (22px) | The command's icon; also the alignment column for the query   |
| Title       | `.result-title`, weight 500                                   |
| Muted text  | The row's `subtitle`, or when there is none its `sourceLabel` |
| Alias chip  | Filled pill, `--bg-hover`, never outlined                     |
| Hotkey      | `KeyboardHint`, inline after the title                        |
| Right edge  | `kindLabel` — what the row is ("Command", "Application")      |

`typeLabel` is **not** shown. It is the internal grouping label the Scripts
and Agents sections route on. Display text comes from `kindLabel` (the right
edge) and `sourceLabel` (after the title), both set in
`resolveItemMeta`. A built-in's source is "Asyar"; an extension's is its
manifest name. The kind labels are translated (`search.kind_command`,
`search.kind_application`).

Key caps (`KeyboardHint`) are **outlined**: a `--kbd-border` hairline and no
fill, so they read the same on glass, on hover and on the selected row.
Section headers in the root list are sentence case, 12px, weight 500,
`--text-secondary`, aligned to the icon edge.

### Hints — the one look for an offer

A **hint** is the launcher offering the user a shortcut, not returning a
result: _"Search only in Coffee"_ today, anything of that kind later. There is
exactly **one** hint look and every hint uses it. Do not design a second one,
and do not restyle a hint to suit its feature.

| Part       | Spec                                                                                  |
| ---------- | ------------------------------------------------------------------------------------- |
| Row        | A normal launcher row (`.result-item`) with `variant: 'hint'`                         |
| Background | `color-mix(in srgb, var(--accent-primary) 10%, transparent)`; 16% on hover            |
| Title      | `var(--accent-primary)`, the usual weight 500 — not bold                              |
| Chip       | The `subtitle`, as a mono chip: 16% accent tint, accent text, `--radius-sm`           |
| Icon       | `HINT_ICON` (`icon:info`) — the same general icon for every hint                      |
| Right edge | The `kindLabel` as on any row, left in the normal muted colour so it does not compete |
| Selected   | Untouched. `.selected-result` wins; the tint only shows while the row is not selected |

How to make one:

```ts
import { HINT_ICON, HINT_VARIANT } from '../services/search/hintLook';

const row: SearchResult = {
  objectId: 'my_hint_x',
  name: t('…title'), // a short imperative: "Search only in Coffee"
  description: '@Coffee', // a short token the row will type or press
  type: 'scope', // anything but 'command' — see below
  icon: HINT_ICON,
  variant: HINT_VARIANT,
  // …score, tier, action
};
```

Rules that keep it one look:

1. **It lives in `LauncherListRow` and nowhere else.** The `.hint-row` and
   `.hint-chip` selectors may not appear in any other file —
   `hintLookGuard.test.ts` fails if they do. To use it, set `variant`; never
   copy the CSS.
2. **A hint is never `type: 'command'`.** After a command row runs, the
   launcher hides itself or clears the query. A hint that rewrites the query
   (as "Search only in…" does) would wipe its own work.
3. **No second colour.** There is no danger or warning hint. A hint is an offer
   in the primary accent; a problem belongs in `WarningBanner` or `ErrorState`.
4. **The chip is a token, not a sentence.** `@Coffee`, `⌘K`, a short word. A
   sentence belongs in the title.
5. **Place it beside what it relates to.** Put it right after the group it
   offers to narrow or extend, not at the end of the list — the end is usually
   below the fold.
6. **Only when it earns its row.** Show a hint when it would change what the
   user can do next. A hint that narrows nothing (one matching command) is noise.
7. **Keep it quiet.** It is meant to be noticed, not to shout: the tint stays at
   10%, never a solid fill. It bends Principle III on purpose, so it is the
   _only_ element allowed to.

Colour is not its only channel: the info icon, the "Search only in…" wording and
the chip all carry the meaning with the hue removed.

### Scrolling

Every scrolling container gets `.custom-scrollbar`. No exceptions — the
checker enforces it, because the platform default scrollbar against Asyar's
surfaces is immediately obvious.

### The settings shell

Settings is a persistent desktop window, not a floating launcher panel. It
follows native macOS System Settings / Raycast Settings.

- **Window & sidebar (`SettingsSidebar`).** Full-height, `220px`. The window
  uses the macOS overlay titlebar (`titleBarStyle: "Overlay"`,
  `hiddenTitle: true`) with a traffic-light top inset. Top to bottom: a soft
  recessed search pill (`⌘F` deep search — no `⌘F` keycap chip inside the
  input), the Account profile card, then nav groups separated by a `1px`
  `--separator` hairline. **No uppercase `APP` / `SYSTEM` group headers** — only
  search `Results` uses a group label. Icon badges are `20px` (`--size-md`):
  transparent when inactive; solid `--accent-primary-fill` with a
  `--text-on-accent` glyph when active. Labels are `font-weight: 500` in both
  states (no bold jump), `transition: none`, and **inactive items have no hover
  background**.
- **Persistent top bar (`SettingsDrillHeader`).** Shown at the top of the right
  pane on every tab: `< | >` pill-shaped (`--radius-full`) back/forward history
  buttons, the current page title or a clickable breadcrumb trail, and an
  optional trailing action slot (`Toggle`, an `Always on` badge, `Uninstall`).
- **Row hover discipline.** In Settings cards and tables, **only rows that drill
  down or navigate on click** get a `:hover` background and a trailing chevron.
  Rows whose only interactive elements are inline controls (`SettingsRow`,
  `ApplicationsTab` rows, non-drillable `ExtensionCommandRows`) must **not**
  highlight on hover.

### The five surfaces

The tokens and components are identical across all three. What differs is
density and how much chrome is acceptable.

| Surface        | Density                                                                   | Notes                                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Launcher**   | Tightest. `--space-2`/`--space-3` inside rows                             | Keyboard-first: every action needs a key path and a `KeyboardHint`. Chrome stays invisible                                                              |
| **Settings**   | Roomier. `--space-3-5`/`--space-5` inside rows, `--space-5` between cards | `SettingsSidebar` (220px) + single-column canvas (max 820px) with persistent `SettingsDrillHeader`, `.section-header` + `SettingsCard` + `SettingsRow`. |
| **Onboarding** | Roomiest. `--space-7`+ between blocks                                     | One idea per stage. `OnboardingStage` owns the frame; a step supplies content, never its own layout                                                     |
| **HUD**        | A single line, no chrome                                                  | Read peripherally, mid-task. It is a standalone webview with no theme injection — the one `design-ok-file` in the repo                                  |
| **Sticky**     | Launcher density, but persistent                                          | Read repeatedly over minutes, so it takes hover states the launcher does not need                                                                       |

---

## 10. Interaction and accessibility

Every interactive element covers every state:

| State            | Pattern                                                                                                   |
| ---------------- | --------------------------------------------------------------------------------------------------------- |
| Hover            | `background: var(--bg-hover)`                                                                             |
| Active / pressed | `.pressable`; desktop `<Button>` changes surface only (`background: var(--bg-selected)`), no scale-shrink |
| Keyboard focus   | Nothing — the global `*:focus-visible` ring handles it                                                    |
| Disabled         | `opacity: 0.5; cursor: default`                                                                           |
| Selected in list | Let `.list-row.selected` / `.selected-result` do it                                                       |

**Desktop cursor discipline (`cursor: default`) — mandatory.** Asyar is a
native desktop app, not a web page. Every interactive control (`Button`,
`IconButton`, `Toggle`, `Checkbox`, `Select`, `SegmentedControl`, `TabGroup`,
sidebar items, list rows, table rows, accordion headers) uses `cursor: default`
(the OS arrow) in all states, including `:hover` and `:disabled`. Never
`cursor: pointer` or `cursor: not-allowed` on a desktop control; reserve
`cursor: pointer` strictly for external web links (`<a href="...">`) and
rendered markdown links.

**Hover must never be mistakable for selection** (Principle III). `--bg-hover`
is neutral; `--bg-selected` carries chroma. That difference is load-bearing —
do not "improve" hover by tinting it.

**The selected row is a flat band, everywhere, and it is not yours to
restyle.** `background-color: var(--bg-selected)` plus
`box-shadow: inset 0 0 2px 0.5px var(--kbd-rim)`, identical in
`.list-row.selected` and `.selected-result`. It never takes a border, a
gradient, or an accent seam — this is the most-seen element in the app and the
most tempting one to make expressive, and it is deliberately plain.

**Focus is already solved globally.** `*:focus-visible` applies
`var(--shadow-focus)` app-wide. Two things break it, both worth knowing:

1. A more specific rule that also sets `box-shadow` (e.g. `.item.active`)
   silently wins. If your component sets `box-shadow` in any state — and the
   Rim is a `box-shadow` — restate the ring in a `:focus-visible` rule
   **after** it.
2. `:focus-within` does not match when the real input is a _sibling_ rather
   than a descendant. Drive the ring off the input with
   `:global(.peer:focus-visible) ~ .track`.

Use `:focus-visible`, not `:focus`, for buttons and rows — `:focus` also fires
on mouse click. Text fields are the exception: they legitimately use `:focus`,
and the global rule already stands aside for `input`/`textarea`/`select`.

Other rules:

- Anything clickable is a `<button>` or `<a>`. A `<div onclick>` needs a
  `role`, a `tabindex`, and a key handler — and is almost always the wrong
  answer.
- `svelte-ignore` uses **underscores** in Svelte 5
  (`a11y_no_static_element_interactions`). The Svelte 4 hyphenated names
  silently suppress nothing.
- Decorative icons get `aria-hidden="true"`; meaningful ones get a label.
- **Never hijack text editing shortcuts**: In views with a search bar or text input, never bind native text editing shortcuts (`⌘⌫` / `Cmd+Backspace`, `⌥⌫`, `⌘A`, `⌘C`, `⌘V`, `⌘X`, `⌘Z`) to list actions or item deletion.
- **Destructive actions belong in ⌘K**: Operations that delete, trash, or uninstall items belong in the `⌘K` Action Panel (styled with `destructive: true`), not bound directly to `⌘⌫`.

---

## 11. Third-party extensions (Tier 2, iframe sandbox)

Extensions run in two sandboxed iframes — a hidden worker and an on-demand
view. Design rules apply to the **view**.

- Every CSS token above is injected automatically, along with the real Satoshi
  and JetBrains Mono files. `var(--bg-primary)`, `var(--font-ui)` etc. just
  work. **The same "never hardcode a colour" rule applies**, and so does the
  voice/fill split.
- Icons come from the `<asyar-icon>` web component: call `registerIconElement()`
  once in the view entry, then `<asyar-icon name="calculator" size="20">`.
  Icons inherit `currentColor`.
- **Never add interactive UI components or a widget kit to `asyar-sdk`** (no
  `asyar-sdk/src/components/`, no `<asyar-select>` / `<asyar-button>` /
  `<asyar-input>`): `<asyar-icon>` + `tokens.css` is the complete SDK UI
  surface (`view.test.ts` enforces this). Structured platform controls belong in
  host-owned declarative APIs (`manifest.json` `preferences`/`arguments`,
  `searchBarAccessory`, `ActionService`); custom views style standard HTML with
  `tokens.css`.
- There is **no bare `asyar-sdk` entry point** — import from `asyar-sdk/view`,
  `asyar-sdk/worker`, or `asyar-sdk/contracts`. The icon helpers are
  DOM-dependent and ship on `/view` only.
- For IDE autocomplete outside the running app, import `asyar-sdk/tokens.css`.

A **theme** extension may override colour, shadow, radius, font family and
duration tokens. It may **not** override `--space-*`, `--font-size-*`,
`--tracking-*` or `--ease-*` — those are design-system-owned, and
`applyTheme` filters them out. A theme recolours the app; it never resizes or
re-times it.

---

## 12. When nothing fits

In order. Do not skip a step.

1. **Re-read the barrel.** `src/components/index.ts` exports ~100 components.
   The thing you want usually exists under a name you did not guess.
2. **Check whether an existing component takes a prop for it.** `EmptyState`
   grew `compact` and `bordered` this way; `Badge` already has five variants.
   Extending beats duplicating.
3. **Build a new reusable component** in `src/components/{category}/`, style it
   with tokens, export it from the barrel, and use it. If it is worth building,
   it is worth making reusable.
4. **A token genuinely missing?** Add it to `:root` in
   `resources/styles/style.css` with a comment saying what it is for, and give
   it a light and dark value if it is not constant. If it is a colour that
   belongs to a palette, add it to **both copies** of that palette —
   `themePalettes.test.ts` will fail if you add it to only one. Then add it to
   `THEME_VAR_NAMES` in `lib/themeVariables.ts` so extension iframes get it.

### The escape hatch

Some values legitimately are not on a scale: a glyph sized to a fixed tile, a
metric pinned to a native platform dimension, a standalone webview with no
theme injection. For those, and only those:

```css
/* design-ok: glyph scaled to the fixed 128px box, not UI text */
font-size: 64px;
```

A reason is required — a bare `design-ok` does not suppress. For a whole file
(there is currently exactly one, the HUD window), use `design-ok-file: <reason>`.

If you find yourself writing the third `design-ok` for the same kind of value,
that is the system telling you a token is missing. Add the token instead.

---

## 13. Before you call it done

Run `pnpm check:design`. It fails on:

| Rule                   | What it catches                                                              |
| ---------------------- | ---------------------------------------------------------------------------- |
| `undefined-token`      | `var(--x)` where `--x` is defined nowhere — the declaration is dead          |
| `token-fallback`       | `var(--x, something)`                                                        |
| `hardcoded-color`      | A hex, `rgb()`, `white` or `black` in a colour property                      |
| `voice-as-fill`        | `--accent-*` as a background under `--text-on-accent`                        |
| `space-as-size`        | `--space-*` on a width or height where a `--size-*` holds the same value     |
| `deprecated-token`     | A new use of `--space-1-5`/`-2-5`/`-5-5`/`-7-5`                              |
| `tailwind-palette`     | `bg-red-500` and friends                                                     |
| `raw-px`               | Pixels on font-size, padding, margin, gap, or border-radius                  |
| `arbitrary-px`         | `min-h-[56px]` and friends                                                   |
| `bare-z-index`         | `z-index: 50`, `z-40`, `z-[100]`                                             |
| `web-cursor`           | `cursor: pointer` / `not-allowed` or `cursor-pointer` / `cursor-not-allowed` |
| `missing-scrollbar`    | A scrolling container with no `.custom-scrollbar`                            |
| `unexported-component` | A component missing from the barrel                                          |
| `stale-a11y-ignore`    | Svelte 4 hyphenated `svelte-ignore` names                                    |

Then check the things a script cannot:

- Did you import components, or write markup? Zero imports from
  `../components` in a new view is a red flag.
- Does it look right in **both** light and dark? Toggle and look.
- **Desaturate the screenshot. Can you still read every state?** Colour is never
  the only channel.
- **Can you name where every number came from?** Pick the three least obvious
  values in your diff and say what derives them. If the answer is "it looked
  right", it is not finished (Principle I).
- **Delete something and look.** Take out the border, the background, the icon,
  the animation — whichever is least load-bearing — and run it. If nothing was
  lost, leave it out (Principle II).
- **Is there exactly one candidate?** Squint at it. If two elements compete for
  the eye, one of them is wrong.
- Adding a hint? It uses `variant: 'hint'` and `HINT_ICON`. Nothing else in the
  row is hand-styled.
- **Does anything cast a sideways drop shadow?** Every cast is `0 Ypx`.
- Does every interactive element have hover, and does Tab show a focus ring?
- Does every action show its key?
- Is there an empty state, a loading state, and an error state?
- Would this look at home next to the rest of the app, or does it look like a
  different program?
