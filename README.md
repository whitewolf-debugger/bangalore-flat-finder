# Flat Finder Bengaluru

Every mapped housing society in Bengaluru on one 3D map, with rents, commute times and what is nearby.

**Live site:** https://whitewolf-debugger.github.io/bangalore-flat-finder/

The data is refreshed every day at 7 pm India time by [a GitHub Actions workflow](.github/workflows/refresh.yml). To refresh it sooner, open the Actions tab, choose "Refresh data and publish", then "Run workflow".

## Run it on your computer

```bash
npm install
npm run refresh
npm start
```

Then open http://localhost:5180. It needs Node 20 or newer and an internet connection for the map background, commutes and wider place search.

| Command | What it does |
|---|---|
| `npm run refresh` | Downloads fresh rents and rebuilds the data. Map data is reused for 7 days; add `-- --all` to fetch it again. |
| `npm run build` | Builds the hosted site into `dist/`. |
| `npm test` | Runs the tests. |

Flats you save are private. On your computer they are kept in `data/my-flats.json`, which is never uploaded. On the live site they stay in your browser.

## Where the data comes from

| Data | Source |
|---|---|
| Societies, buildings, amenities, places, offices | OpenStreetMap contributors (ODbL) |
| Asking rents by area | RentWise (CC BY 4.0) |
| Rents tenants pay, by area and for some societies | bengaluru.rent |
| Commutes and routes | OSRM public server. Empty-road times, multiplied by the traffic setting. |
| Place search | Photon and Nominatim |

## What it can't tell you

- It does not know which flats are vacant. Each society and area links to live listings on the rental sites.
- A rent marked `~` is the median for the area, not for that society.
- Societies nobody has drawn on OpenStreetMap are missing, and an amenity not shown may still exist.

## Credits

Built on [kairothq/flat-finder](https://github.com/kairothq/flat-finder) (its `package.json` states the MIT licence): the map, filters, society cards, lists, tour and look come from there. Its Gurgaon data and its Magicbricks crawler are not used, because Magicbricks' terms prohibit automated downloads.
