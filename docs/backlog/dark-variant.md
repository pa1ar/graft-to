# Tailwind `dark:` follows the OS, colors follow the site theme

Found 17 Dec 2026 during the move out of 1ar.io (Fable review).

The `--graft-*` colors switch on `html.dark` (the 1ar.io theme toggle). The Tailwind `dark:` variants (about 20 uses, for example `dark:prose-invert`, `dark:bg-destructive/20`) compile to `@media (prefers-color-scheme: dark)`, because neither the site build nor this build defines `@custom-variant dark`. With the site in dark mode and the OS in light mode, those few rules show their light variant.

Fix: add `@custom-variant dark (&:where(.dark, .dark *));` to `src/styles/graft-tailwind.css`, then check the node preview, tag rename dialog and the combobox popup (its literal `dark` class would then force dark styling) in all four theme and OS combinations.

Related, latent: the combobox `Positioner` (`src/components/ui/combobox.tsx`) has no `data-slot`, so the scoped styles would miss it in a portal. Nothing imports the combobox today.
