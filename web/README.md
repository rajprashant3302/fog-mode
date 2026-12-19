# Web app (`@fogmode/web`)

React + Vite + TypeScript + Tailwind CSS v4, stored in S3 and served by a small Lambda behind an
HTTP API, with no CDN ([infra/terraform/modules/web](../infra/terraform/modules/web)). The Lambda
adds the security headers (CSP, HSTS) and serves `index.html` for client-side routes. Every deploy builds it against
that environment's API and uploads it.

```text
src/
├── app/              Router, layout, header and footer, not-found page
├── pages/            One folder per page and owner (see pages/README.md)
│   ├── home/             Landing page, with the GSAP scroll scenes
│   ├── trip-entry/       Enter two to four trains and contact details (Mrinal)
│   └── verdict/          The live verdict for one trip, updated without a reload (Prashant)
├── components/
│   ├── ui/               shadcn/ui components (new-york), added with the shadcn CLI
│   └── StationField.tsx  Station search box: debounced, with a loader and "Did you mean"
├── lib/
│   ├── api.ts            Typed client for the trips API; pages never call fetch directly
│   ├── daypart.ts        Sunrise and sunset for today, and the part of the day it is now
│   ├── daypart-context.tsx  Keeps the page dressed for the time of day
│   ├── owner-key.ts      A trip's owner key, read from the creator's link (#key=)
│   ├── stations.ts       Station search cache, debounce, and code -> name labels
│   └── use-live-trip.ts  Polls a trip every 15 s while the tab is visible
└── styles/           index.css: the Tailwind entry and design tokens (@theme)
```

## Styling

Tailwind utilities and shadcn/ui components only: no hand-written CSS files. Colours are tokens
in `src/styles/index.css`: the shadcn set (`bg-card`, `text-muted-foreground`, `border-border`,
`text-primary`) and the alert states (`text-ok`, `text-watch`, `text-risk`, `text-missed`, each
with a `-soft` background). Add a token there rather than a one-off hex value.

The site follows the visitor's clock through eight parts of the day: early morning, morning,
midday, afternoon, golden hour, dusk, night and late night. Their start times come from today's
sunrise and sunset (worked out in the browser for New Delhi on Indian time, or roughly for the
visitor's time zone), so dusk starts earlier in December than in March. `lib/daypart-context.tsx`
puts the part on `<html data-daypart>` and turns `.dark` on for the dark ones, and each part has its
own set of tokens in `index.css`, including the hero scene's (`--sky-1`, `--hill-near`, `--coach`,
`--stars`, `--kites`, ...). The page re-checks every 30 s and cross-fades to the next part on its
own; there is no switch, and nothing is stored. Sections that are always at night (the example
night) carry `scene-night dark`.

Motion uses GSAP with `@gsap/react` (`useGSAP`), and always respects `prefers-reduced-motion`.
Scroll-pinned scenes run only on screens at least 1000 × 700; smaller screens get the same
content without pinning.

## Develop

Copy `.env.example` to `.env.local` and set `VITE_API_BASE_URL` to the dev API, the
`trips_api_url` output of `./scripts/infra.ps1 -Action output -Environment dev`. The dev API
allows `http://localhost:5173`.

```powershell
npm run dev -w @fogmode/web
```

```powershell
npm run build -w @fogmode/web
```
