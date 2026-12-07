# TIG Season 26/27

The dashboard reads the published TIG workbook. Keep automatic republishing enabled for the whole workbook. Name roster tabs GP 1–GP 4 and result tabs GW 2–GW 38. Spaces between GP or GW and the number are optional.

| GP | Gameweeks |
|---|---|
| 1 | 2–5 |
| 2 | 6–10 |
| 3 | 11–30 |
| 4 | 31–38 |

The dashboard lists published GPs and opens the latest matching gameweek. The score table shows Player, Assignment, Raw, Multiplier and Final with the two manager rows highlighted. The DC, H2H and Races panels display the values supplied by the selected gameweek sheet. The Squad control opens the GP roster and team members.

The frontend checks for changes on load, on Refresh data and every five minutes while the page is visible. Saved results can appear immediately, and the dashboard preloads nearby published gameweeks. The roster loads when Squad is opened. Netlify caches successful sheet responses for up to 60 seconds.

## Deploy to Netlify

1. Unzip the package and commit its contents to a GitHub repository.
2. In Netlify choose Add new project, then Import a Git repository.
3. Select the repository and deploy. The included netlify.toml serves public/ and deploys the function under netlify/functions/. Leave the build command blank.
4. Open the Netlify URL to check that the latest GP and gameweek load.

Deploy code and design changes by pushing to the connected branch. Update results and add GP and GW tabs in the same Google Sheet.
