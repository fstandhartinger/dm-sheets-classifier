# Google Workspace Marketplace listing

- Application name: DM Classifier: AI Text Classification
- Marketplace URL: https://workspace.google.com/marketplace/app/dm_classifier_ai_text_classification/839405172961
- Developer: Decision Models (productivity-boost.com Betriebs UG (haftungsbeschränkt) & Co. KG), https://decisionmodels.io
- Category: Office applications / Productivity. Language: English
- Pricing: Free of charge with paid features
- Links: https://sheets.decisionmodels.io/terms · https://sheets.decisionmodels.io/privacy · support https://sheets.decisionmodels.io/classify-text-google-sheets, info@decisionmodels.io
- Permissions: `spreadsheets.currentonly` (only the spreadsheet you use it in), `script.external_request` (send the chosen cells to our classifier)

## Short description
Text classifier for Google Sheets™. Put each row into one of your categories with a confidence score; unsure rows go to a review tab. Google Sheets™ is a trademark of Google LLC.

## Detailed description
Sort feedback, tickets, survey answers or leads into the categories you name.

=DM_CLASSIFY(A2:A100, "Bug, Billing, Praise", TRUE)

The formula returns one of your categories for every row. With TRUE it adds a confidence value from 0 to 1.

What you can do
• DM_CLASSIFY: exactly one of your categories per row
• DM_YESPROB: the probability that the answer to a yes/no question is "yes", for example "Is the customer angry?"
• DM_SCORE: a rating from low to high, for example "How urgent is this?"
• Classify a selected column from the menu and get plain values that never recalculate
• Collect all rows below 80% confidence in a review tab, correct them with a drop-down and write them back

Your data
• Only the cells you pass to a formula or select in the menu are sent
• Texts are processed in the EU and not stored on our servers
• The add-on can only open the spreadsheet you use it in

Getting started
In each spreadsheet, first open Extensions > DM Classifier > Set licence key. After that the formulas work there.

Prices
200 rows are free with a test key, no payment details needed. After that: 25,000 rows for €5 once, 100,000 rows a month for €9, or 300,000 rows a month for €19, plus VAT.
Get a key: https://sheets.decisionmodels.io/classify-text-google-sheets

Google Sheets™ is a trademark of Google LLC.
