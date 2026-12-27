---
name: cluub-frontend
description: Frontend standards for Cluub apps - pages, components, layouts, state, events, accessibility, loading/empty/error states and theming. Use when writing or reviewing anything in ui/pages, ui/components or ui/layouts.
---

# Cluub frontend standards

## Pages (`ui/pages/`)
- A page owns its state (`state ...`) and actions, and talks to the backend only through apis (`uses SomeApi`).
- Load data in `when loaded`; never call an api inside a view expression (E117). The server runs it too, to send the page with its data already drawn, so load with `get` routes that change nothing.
- Every page has `about` and a `title`, and uses the shared `layout`.
- Pages for signed-in users get a guard after `at`: `for signed in else go to "/login"` or `for role "admin"`. It only hides the page; the api routes it calls need their own guards.

- Sections with sub-pages (settings, account) use an outer page with a `slot` and inner pages `inside` it (they can nest further, like `Profile` inside `Settings` inside `Account`); filters and paging belong in the address (`go to "/shop?q={q}"`, read with `query.q`) so links can be shared.
- Colours, radius and fonts come from a `theme` in `ui/themes/` (tokens like `primary "#7c3aed"`), never hard-coded per element; use utility classes (`p-2`, `text-muted`, `hide-small`) before writing CSS.
- Pages that show shared data (boards, queues, chats) add `when "StoreName" changes` and reload through the api there; never send data over `notify`.
- Use the built-in UI kit before building your own: `table` for lists of records (with `search` and `pageSize`), `fields draft, type Model` for a whole form from a model and `field` for single inputs (both show the server's validation messages), `modal` / `drawer` bound to a yes/no state, `tabs`, `menu`, `date`, `combobox` (pick one of a list; `autocomplete` when any text is fine), `chart` (bar, hbar, line, area, pie, donut; `series ["a", "b"]` for several numbers per item).
- File inputs are `upload photo, label "Photo", accept "image/*"` bound to a state; send the state to an api `file` parameter and show images with `image photo.url, alt "..."`.

## Components (`ui/components/`)
- Reusable: data comes in with `takes`, behaviour goes out with `action` callbacks (`takes onSave: action`). Keep only UI state in a component (`state open = false`, an `action toggle()`); data and api calls stay in the page. Wrap caller content with `slot`. Styles for one component go in its `css """..."""` block (scoped to its own elements, not to slot content); shared styles go in `theme.css`.
- Name them by what they show (`OrderCard`, `PriceTag`), not where they are used.

## Layouts (`ui/layouts/`)
- Exactly one `slot` (W107). Navigation lives in the layout, not in each page.

## States every screen needs
- **Loading**: `spinner` while data is on its way.
- **Empty**: `if items is empty` with a helpful message and next step.
- **Error**: rely on the automatic toast for server messages; add inline text for field-level guidance.
- **Disabled**: `disabled draft is empty` on buttons that can't act yet.

## Accessibility (WCAG 2.2 AA)
- Every `input`/`select` has a meaningful `placeholder` or `label`; every `checkbox` and icon-like button has a `label`.
- Every `image` has an `alt`.
- Use `heading` once per page, then `subheading`; don't fake headings with `text`.
- Don't convey meaning with colour alone; the default theme already meets contrast, keep custom `theme.css` colours at 4.5:1 for text.

## Styling
- Use `style primary|danger|ghost|muted` and the theme variables; override colours only in `theme.css` and keep to the Okabe–Ito palette.

## Checklist before finishing
UI test for the main flow (`render`, `type`, `click`, `expect screen has`) · loading, empty and error states · labels on all controls · no E117/E112/E113.
