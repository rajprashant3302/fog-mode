# Web app (`@fogmode/web`)

React + Vite + TypeScript, hosted on Amplify (`amplify.yml` at the repository root).

```text
src/
├── app/          Router, layout, not-found page (Prashant)
├── pages/
│   ├── trip-entry/   Enter both legs and contact details (Mrinal)
│   └── verdict/      The live verdict for one trip (Prashant)
├── components/   Shared pieces, such as the alert badge
├── lib/api.ts    Typed client for the trips API; pages never call fetch directly
└── styles/       Global CSS and design tokens
```

## Develop

Copy `.env.example` to `.env.local` and set `VITE_API_BASE_URL` to the ingest stack's
`TripsApiUrl` output.

```powershell
npm run dev -w @fogmode/web
```

```powershell
npm run build -w @fogmode/web
```
