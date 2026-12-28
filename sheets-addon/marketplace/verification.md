# OAuth verification

Scope: https://www.googleapis.com/auth/script.external_request

Why it is needed: The add-on's only function is to classify the text cells that the user passes to a formula (DM_CLASSIFY, DM_YESPROB, DM_SCORE) or selects before choosing "Classify selected column". It sends those texts and the user's categories over HTTPS to one endpoint of our own service, https://sheets.decisionmodels.io/api/classify, and writes the answers into the sheet. Apps Script requires this scope for UrlFetchApp. The manifest's urlFetchWhitelist allows only https://sheets.decisionmodels.io/. There is no narrower scope for this.

Data use: texts are processed in memory in the EU to return the answer and are not stored, not used for training, not shared for advertising. Repeated answers are cached in the user's own document cache for up to six hours. Access to the spreadsheet itself uses the non-sensitive scope spreadsheets.currentonly.

Demo video (unlisted): https://youtu.be/gzBQ1hCybtQ
