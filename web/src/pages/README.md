# Pages

One folder per page, owned by one person, so the two of you never edit the same file.

| Folder        | Route            | Owner    |
| ------------- | ---------------- | -------- |
| `home/`       | `/`              | Shared   |
| `trip-entry/` | `/start`         | Mrinal   |
| `verdict/`    | `/trips/:tripId` | Prashant |

Add a route in `src/app/router.tsx`. Put pieces used by more than one page in `src/components/`.
The shell (`src/app/Layout.tsx`) adds the header and footer but no width or padding: each page
sets its own. shadcn/ui components are in `src/components/ui/` (import them from
`@/components/ui/<name>`), and the theme tokens are in `src/styles/index.css`.
