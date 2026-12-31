# Ekam screen styles
All colours are variables at the top of `public/style.css`, with light and dark values. Use the variables, never fixed colours, so both modes work.
- Page: `<div class="wrap page">`. Two columns: `.two`. Full-width section: `section.band`, tinted with `.tint`.
- Cards: `.cards` around `.card`. Peacock summary panel: `.lead`. Large number: `.px`.
- Tabs and switches: `.seg` with buttons that set `aria-pressed`. Status: `.tag`, plus `.good`, `.bad` or `.wait`.
- Tables: wrap in `.scroll`; add `.hide` to columns a phone can drop. Coin and name: `.name` with `coinIc(sym)`. Change badge: `chip(value)`.
- Buttons: `.btn` or `button`; main action `.gold`, small link-like action `.quiet`. Forms: `label` then `input`, with `<p class="err" role="alert">`.
- Icons: `ic('name')` from the symbols at the top of `index.html`. Coins: symbols in `coins.svg`; a coin without one needs a letter fallback.
- New pages: add links to `.menu` in `index.html` (the More menu on phone and computer). The desktop nav has room for three more items. The phone bar stays at five, so put `class="hide"` on extra nav links.
- Tour: the steps are in `public/guide.js`, and the part of the page each step marks is in `style.css` under the step's id. Hints: `HINTS` in the same file.
- Phone layout starts at 820px and narrower. Check 390px and 1280px, light and dark.
