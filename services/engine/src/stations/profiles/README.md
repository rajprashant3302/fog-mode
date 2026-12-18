# Station profiles

Data the engine ships with, imported by `src/stations/catalog.ts` so esbuild bundles it.

- `defaults.json`: typical transfer minutes by station size (up to 3 platforms: 8 min; up to 8: 12
  min; more: 20 min), used when no profile exists or a platform is unknown. These are starting
  values from the plan: tune them as real changes come in.
- `<STATION_CODE>.json`: one file per change station you have measured, named by its Indian
  Railways code in capitals (for example `NDLS.json`). Record where the stairs, lifts and
  footbridges are, so `src/model/transfer.ts` can work out walking distances between platforms.
  Import each new file in `catalog.ts`.

Add a profile for every change station used in the demo, using this format (marking unmeasured
values explicitly as assumptions):

```json
{
  "code": "CNB",
  "assumption": true,
  "assumptionNote": "Unmeasured assumption note",
  "platformCount": 10,
  "defaultBridgeMeters": 75,
  "defaultStairFlights": 2
}
```
