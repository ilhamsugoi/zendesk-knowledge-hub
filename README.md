# Zendesk Knowledge Hub

Google Apps Script dashboard for syncing Zendesk Guide content and GA4 Help Center analytics into Google Sheets, with an FAQ draft and Slack review workflow.

This project is designed as an operational knowledge-base hub: it pulls content inventory, search demand, article performance, content gaps, and FAQ approval status into a single Sheet-backed dashboard and web app.

## Project Files

```text
Code.gs             Apps Script backend
index.html          Apps Script web app UI
style.css           Paste as style.html in Apps Script
appsscript.json     Apps Script manifest + Analytics Data API service
docs/index.html     Static GitHub Pages live demo
package.json        Local preview and syntax check scripts
LICENSE             MIT License
```

## Live Demo

The `docs/` folder contains a static GitHub Pages demo. It uses sample data so the dashboard can be viewed publicly without access to Google Sheets, Zendesk, GA4, or Slack.

The demo also includes a **Real Implementation Evidence** section. Save real screenshots with these exact filenames:

```text
docs/assets/evidence/web-overview-dashboard.png
docs/assets/evidence/faq-workflow-dashboard.png
docs/assets/evidence/slack-review-buttons.png
docs/assets/evidence/sheets-dashboard-report.png
```

The images will automatically appear in the demo page when the filenames match.

Before publishing the demo publicly, redact real customer names, campaign names, search queries, Slack user/email details, sheet IDs, document URLs, and operational metrics from these screenshots.

Run the demo locally:

```text
npm run preview
```

Then open:

```text
http://localhost:4173
```

Deploy with GitHub Pages:

1. Push this repository to GitHub.
2. Open `Settings` -> `Pages`.
3. Select `Deploy from a branch`.
4. Select branch `main` and folder `/docs`.
5. Save. GitHub will generate the live demo URL.

Note: the `docs/` page is a static UI demo. The production version runs on Google Apps Script using `Code.gs`, `index.html`, `style.css`, and `appsscript.json`.

## Output Sheets

Zendesk sync creates:

```text
Dashboard
Tracker
Full Content
Sync Log
```

GA4 sync creates:

```text
GA Search Dashboard
GA Search Queries
GA Search Trends
GA Article Pages
GA Content Gaps
```

FAQ workflow creates:

```text
FAQ Drafts
FAQ Template
```

`FAQ Template` contains the FAQ writing template, guide, checklist, and NotebookLM prompt pack in one sheet.

## Script Properties

Required:

```text
SPREADSHEET_ID=<google-sheet-id>
ZENDESK_SUBDOMAIN=<zendesk-subdomain>
ZENDESK_LOCALE=en-us
GA4_PROPERTY_ID=<ga4-property-id>
```

Optional:

```text
ZENDESK_EMAIL=<zendesk-email>
ZENDESK_API_TOKEN=<zendesk-api-token>
ZENDESK_INCLUDE_COMMENTS=false
GA4_START_DATE=30daysAgo
GA4_END_DATE=today
GA4_ROW_LIMIT=10000
GA4_CAMPAIGN_NAME=<campaign-name>
FAQ_MASTER_DOC_ID=<google-doc-id-master-faq>
FAQ_DRAFT_FOLDER_ID=<google-drive-folder-id>
SLACK_BOT_TOKEN=<xoxb-bot-token>
SLACK_WEBHOOK_URL=<incoming-webhook-url>
```

`FAQ_MASTER_DOC_ID` is optional. If empty, `setupFAQDraftWorkflow` creates a new master document and stores the ID in Script Properties.

`FAQ_DRAFT_FOLDER_ID` is optional. If set, new draft docs and the new master doc are moved into that Drive folder.

`SLACK_WEBHOOK_URL` is optional and can be used as a fallback for review notifications.

`SLACK_BOT_TOKEN` is recommended for direct reviewer DMs. The `Reviewer` column in `FAQ Drafts` can contain a Slack email, Slack user ID (`U...`), or mention (`<@U...>`). If no bot token is configured, the system falls back to `SLACK_WEBHOOK_URL`.

Required Slack bot scopes:

```text
chat:write
im:write
users:read
users:read.email
```

For Slack `Approve` / `Request Revision` buttons, enable **Interactivity & Shortcuts** in the Slack app and set the **Request URL** to the Apps Script Web App URL. The web app must be deployed with access set to `Anyone`, because Slack sends requests from Slack servers.

The script creates `SLACK_ACTION_SECRET` automatically the first time a review button is sent. The secret is embedded in button payloads to reduce the risk of random requests changing sheet status.

## Security Notes

Do not commit real values for Slack tokens, Zendesk API tokens, GA4 property IDs, Google Sheet IDs, Google Doc IDs, webhook URLs, or Apps Script Web App URLs. Store them only in Apps Script **Script Properties**.

The Apps Script manifest uses `executeAs: USER_DEPLOYING` and `access: ANYONE_ANONYMOUS` so Slack interactive buttons can call the web app. Treat the deployed Web App URL as sensitive because the dashboard UI can run sync and maintenance actions from the owner's account.

If the dashboard is used by a wider team, restrict who receives the Web App URL, keep it out of public docs and screenshots, and rotate the deployment URL if it is accidentally shared. The Slack button flow is protected by `SLACK_ACTION_SECRET`, but the normal web dashboard actions are intended for trusted operators.

Example campaign audit:

```text
GA4_CAMPAIGN_NAME=Example Campaign
GA4_START_DATE=2026-04-01
GA4_END_DATE=2026-04-30
```

## Deploy to Apps Script

1. Create a Google Sheet and copy its Spreadsheet ID.
2. Create an Apps Script project.
3. Create these files:
   - `Code.gs` as Script
   - `index` as HTML
   - `style` as HTML
4. Paste `Code.gs` into the Apps Script `Code.gs` file.
5. Paste `index.html` into the Apps Script `index.html` file.
6. Paste `style.css` into the Apps Script `style.html` file.
7. Copy `appsscript.json` into the Apps Script manifest.
8. In Services, enable **Google Analytics Data API** as `AnalyticsData`.
9. Set Script Properties.
10. Run:

```text
syncZendeskGuideToSheets
syncGA4HelpCenterDashboard
syncZendeskArticlesToFAQMasterDoc
```

`syncGA4HelpCenterDashboard` fills GA4 detail sheets (`GA Search Queries`, `GA Article Pages`, `GA Search Trends`, `GA Content Gaps`, `GA Search Dashboard`) and also updates the main `Dashboard` sheet with Zendesk Tracker metrics, Search Demand Summary, Article Performance, and FAQ workflow metrics.

## Main Report Action

The web app button `Pull All Reports` calls:

```text
runAllHelpCenterReports
```

This function runs Zendesk sync first, then GA4 sync, then refreshes the main `Dashboard` sheet as the combined finished report.

The web app also displays a full metric dashboard with sidebar sections:

```text
Overview
Zendesk
GA4
FAQ
Tools
```

Metrics are read from the existing sheets through:

```text
getWebAppDashboardMetrics
```

Metrics refresh when the web app opens, after a sync action finishes, or when the user clicks `Refresh`.

## Clear Report Sheets

The web app button `Clear Report Sheets` calls:

```text
clearAllSpreadsheetSheets
```

This deletes report sheets while preserving:

```text
FAQ Drafts
FAQ Template
```

If those two FAQ sheets do not exist yet, the script creates them first.

The `Status` column in `FAQ Drafts` uses a dropdown:

```text
Draft
Ready for Review
Revision Needed
Approved
Added To Master
Archived
```

## FAQ Workflow

Setup:

```text
setupFAQDraftWorkflow
```

Refresh only the FAQ template sheet:

```text
createFAQTemplateSheet
```

Available web app actions:

```text
New FAQ Draft
Send Latest Review
Sync Approved
Auto Sync
```

Workflow:

1. Click `New FAQ Draft` and enter title, owner, reviewer, and source.
2. Apps Script creates a Google Docs draft and logs it in `FAQ Drafts`.
3. Fill the draft manually or with NotebookLM.
4. Send review via `Send Latest Review` if `SLACK_BOT_TOKEN` or `SLACK_WEBHOOK_URL` is configured.
5. Reviewer can approve or request revision from Slack.
6. Approved drafts can be appended to the master doc with `Sync Approved`.
7. Click `Auto Sync` once to install a time-based Apps Script trigger. The trigger runs `syncApprovedFAQDraftsToMaster` every 15 minutes so approved drafts can be synced automatically.

## Formatting

If sheets already exist and only need layout cleanup, run:

```text
reformatAllSheets
```

The formatter applies frozen rows/columns, filters, custom column widths, section headers, banding, and hidden gridlines.

## Notes

- `GA Search Queries` does not show raw URL columns. Search terms are parsed from Zendesk `query=...` URL parameters.
- `GA Content Gaps` works best after `syncZendeskGuideToSheets`, because gap analysis uses the `Tracker` tab as the article inventory.
- `ZENDESK_INCLUDE_COMMENTS=true` counts comments per article, but it may slow down sync if the Help Center has many articles.
- The master FAQ only accepts drafts with `Approved` status, so unfinished drafts do not enter the master document.
- `syncZendeskArticlesToFAQMasterDoc` replaces the master document with live articles from Zendesk. Use it when the Google Docs master should mirror Help Center content, not when the doc is intended as a manual editing source.

## License

MIT License. See [LICENSE](LICENSE).
