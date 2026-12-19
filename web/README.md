# Web app (`@fogmode/web`)

React + Vite + TypeScript + Tailwind CSS v4, stored in S3 and served by a small Lambda behind an
HTTP API, with no CDN ([infra/terraform/modules/web](../infra/terraform/modules/web)). The Lambda
adds the security headers (CSP, HSTS) and serves `index.html` for client-side routes. Every deploy builds it against
that environment's API and uploads it.

```text
src/
├── app/          Router, layout, not-found page (Prashant)
├── pages/
│   ├── trip-entry/   Enter both legs and contact details (Mrinal)
│   └── verdict/      The live verdict for one trip (Prashant)
├── components/   Shared pieces, such as the alert badge
├── lib/api.ts    Typed client for the trips API; pages never call fetch directly
└── styles/       index.css: the Tailwind entry and design tokens (@theme)
```

## Styling

Tailwind utilities only: no hand-written CSS files. The colours are tokens in
`src/styles/index.css`, used as `bg-brand`, `text-muted`, `border-line`, and `text-risk` /
`bg-risk-soft` for alert states. Add a token there rather than a one-off hex value.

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
