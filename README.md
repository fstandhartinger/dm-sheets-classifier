# Sheet Classifier

Sort spreadsheet text into your own categories, with a confidence score per row and a review list for the unsure ones.

- Web tool for CSV and Excel files, free for 200 rows a day: https://sheets.decisionmodels.io
- Google Sheets formulas `=DM_CLASSIFY()`, `=DM_YESPROB()`, `=DM_SCORE()`: [`sheets-addon/Code.gs`](sheets-addon/Code.gs), [setup guide](https://sheets.decisionmodels.io/classify-text-google-sheets)

## Formulas

```
=DM_CLASSIFY(A2:A100, "Bug, Billing, Praise", TRUE)
=DM_YESPROB(A2:A100, "Is the customer angry?")
=DM_SCORE(A2:A100, "How urgent is this?")
```

## Run locally

```
pip install -r requirements-dev.txt
pytest
SECRET_KEY=dev DM_API_KEY=... uvicorn app.main:app
```

FastAPI with server-rendered pages. Files are parsed in the browser. Row texts are passed to the [Decision Models API](https://decisionmodels.io) (`reax-1.5`, EU) in memory and are never stored or logged.

Environment: `SECRET_KEY`, `DM_API_KEY`, `DATABASE_URL`, `STRIPE_SECRET_KEY`, `STRIPE_PRICE_SOLO|TEAM|PACK`, `PUBLIC_BASE_URL`, `STATS_TOKEN`, and `SES_SMTP_USER`/`SES_SMTP_PASSWORD` or `RESEND_API_KEY`.

## Licence

`sheets-addon/` is MIT licensed. The rest is © productivity-boost.com Betriebs UG (haftungsbeschränkt) & Co. KG, all rights reserved. `app/static/xlsx.mini.min.js` is SheetJS Community Edition (Apache-2.0). Inter and Inter Tight are under the SIL Open Font License.
