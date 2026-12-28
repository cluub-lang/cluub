# theme

A `theme` sets the look of the whole app through **design tokens**: colours, corner radius, spacing and font. An app can have several themes (light, dark, a brand theme) and pages can switch between them. Themes live in `ui/themes/`.

## Syntax

```cluub
theme Brand
  about "Our colours"
  primary "#7c3aed"
  radius "14px"
  font "Inter, ui-sans-serif, sans-serif"

theme Night
  mode "dark"
  background "#0b1020"
  surface "#111827"
  text "#e5e7eb"
  primary "#a78bfa"
```

Each line is a token and a fixed text value (**E129** for an unknown token or a computed value).

| Token | What it sets | Default |
|---|---|---|
| `primary`, `primaryText` | buttons with `style primary`, links, focus rings; and the text on them | blue, white |
| `background`, `surface` | the page, and cards / inputs | light grey, white |
| `text`, `muted` | normal and secondary text | dark slate, grey |
| `border`, `controlBorder` | card borders, and input / button borders | light grey, grey |
| `danger`, `success` | `style danger`, error toasts; success badges | orange-brown, green |
| `radius`, `gap` | corner radius, and the spacing unit used by rows, grids and utility classes | `10px`, `12px` |
| `font` | the font family | the system font |
| (CSS) `--chart-1` … `--chart-6` | the colours of chart series (pie and donut slices); `--chart-1` follows `primary` | colour-blind-safe set |
| `mode` | `"light"` or `"dark"`: tells the browser which way scroll bars and form controls should look | follows the system |

Tokens you leave out keep the default theme's value, including its automatic dark mode.

## Choosing a theme

* **Default.** `theme "Brand"` in [`app`](/reference/app) makes it the starting theme.
* **Switching.** `use theme "Night"` in a page or component action switches the whole app at once and remembers the choice in this browser, so it is used next time too. `currentTheme` is the name of the active theme (or `nothing`).

```cluub
theme Night
  mode "dark"
  background "#0b1020"

page Preferences at "/preferences"
  action night()
    use theme "Night"
  view
    text "Theme: {currentTheme}"
    button "Dark theme", on click night
```

## Utility classes

For one-off spacing and alignment, the built-in stylesheet has small utility classes to use with `class`:

| Classes | What they do |
|---|---|
| `p-0` to `p-4`, `m-0` to `m-4`, `mt-2`, `mb-2` | padding / margin in steps of the `gap` token |
| `gap-0`, `gap-1`, `gap-3` | the space between items of a `row`, `column` or `grid` |
| `text-left`, `text-center`, `text-right` | alignment |
| `text-muted`, `text-primary`, `text-danger`, `text-success` | text colour from the tokens |
| `small`, `large`, `bold`, `italic`, `nowrap` | text size and weight |
| `w-full`, `max-w-sm`, `max-w-md`, `center` | width, and centring a block |
| `flex`, `wrap`, `grow`, `items-center`, `justify-between` | flexible layout |
| `rounded`, `shadow`, `border` | corners, shadow and border from the tokens |
| `hide-small`, `only-small` | hide on narrow screens (under 641px), or show only there |

<!-- demo
page Saved at "/"
  view
    {{example}}
-->
```text
card, class "p-3 shadow max-w-md center"
  text "Saved", class "text-success bold"
```

For anything else, add a `theme.css` file at the project root; it is loaded after the built-in styles ([Custom theme and styling](/cookbook/theming)).

## Behaviour

* Themes compile to CSS variables (`:root[data-theme="Brand"] { --primary: #7c3aed; }`) in `/_cluub/themes.css`. Switching sets `data-theme` on the page, so it costs no redraw of your data.
* Values are plain CSS text; characters that could end the CSS rule (`;`, `{`, `}`, `<`, `>`) are refused (**E129**).
* A component's `css` block is scoped to that component and written to the same `/_cluub/themes.css` file, after the themes.
* In tests, `use theme` changes `currentTheme` (there is no browser to paint).

## Edge cases & limits

* Styles for one component go in its `css` block ([scoped styles](/reference/component#scoped-styles)); shared styles go in `theme.css`.
* A theme switch is remembered per browser, not per user account.

## See also

* [app](/reference/app)
* [View elements](/reference/view-elements)
* [Custom theme and styling](/cookbook/theming)
