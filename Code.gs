const FAQ_DRAFT_HEADERS = [
  'FAQ ID',
  'Title',
  'Owner',
  'Reviewer',
  'Doc URL',
  'Doc ID',
  'Status',
  'Source / Campaign',
  'Created At',
  'Updated At',
  'Reviewed At',
  'Added To Master At',
  'Slack Review Link',
  'Notes'
];

const FAQ_DRAFT_STATUS_OPTIONS = [
  'Draft',
  'Ready for Review',
  'Revision Needed',
  'Approved',
  'Added To Master',
  'Archived'
];

function doGet() {
  return HtmlService.createTemplateFromFile('index')
    .evaluate()
    .setTitle('Zendesk Knowledge Hub')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function doPost(e) {
  const payload = parseSlackInteractivePayload_(e);
  if (payload && payload.type === 'block_actions') {
    return handleFAQSlackInteractive_(payload);
  }
  return json_({ ok: false, error: 'Unsupported request' });
}

function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

function syncZendeskGuideToGrivySheets() {
  return syncZendeskGuideToSheets();
}

function syncZendeskGuideToSheets() {
  const subdomain = getProp_('ZENDESK_SUBDOMAIN');
  if (!subdomain) throw new Error('ZENDESK_SUBDOMAIN is missing in Script Properties.');
  const locale = getProp_('ZENDESK_LOCALE', 'en-us');
  const includeComments = String(getProp_('ZENDESK_INCLUDE_COMMENTS', 'false')).toLowerCase() === 'true';
  const base = 'https://' + subdomain + '.zendesk.com/api/v2/help_center/' + locale;
  const categories = fetchZendeskPages_(base + '/categories.json', 'categories');
  const sections = [];
  const articles = [];

  categories.forEach((category) => {
    const categorySections = fetchZendeskPages_(base + '/categories/' + category.id + '/sections.json?per_page=100', 'sections');
    categorySections.forEach((section) => {
      sections.push(section);
      const sectionArticles = fetchZendeskPages_(base + '/sections/' + section.id + '/articles.json?per_page=100', 'articles');
      sectionArticles.forEach((article) => {
        articles.push({
          id: article.id,
          title: article.title,
          author_id: article.author_id || '',
          category_name: category.name,
          section_name: section.name,
          url: article.html_url,
          api_url: article.url,
          status: normalizeTrackerStatus_(article.draft ? 'draft' : 'active', article.title + ' ' + section.name + ' ' + arrayToText_(article.label_names)),
          draft: Boolean(article.draft),
          promoted: Boolean(article.promoted),
          labels: arrayToText_(article.label_names),
          content_tags: arrayToText_(article.content_tag_ids),
          comments_disabled: Boolean(article.comments_disabled),
          permission_group_id: article.permission_group_id || '',
          user_segment_id: article.user_segment_id || '',
          vote_count: Number(article.vote_count || 0),
          vote_sum: Number(article.vote_sum || 0),
          comments_count: includeComments ? getZendeskArticleCommentsCount_(base, article.id) : '',
          created_at: article.created_at,
          updated_at: article.updated_at,
          edited_at: article.edited_at,
          body: article.body || '',
          notes: ''
        });
      });
    });
  });

  writeZendeskSheets_(articles, 'Synced from Zendesk Guide API');
  return { ok: true, categories: categories.length, sections: sections.length, articles: articles.length };
}

function syncGA4HelpCenterDashboard() {
  const searchRows = syncGA4SearchQueriesToSheet_();
  const articleRows = syncGA4ArticlePagesToSheet_();
  const trendRows = generateGA4SearchTrends_(searchRows);
  const gapRows = generateGA4ContentGaps_(searchRows);
  generateMainHelpCenterDashboard_(searchRows, articleRows, gapRows, trendRows);
  generateGA4SearchDashboard_(searchRows, articleRows, gapRows, trendRows);
  return {
    ok: true,
    searchQueries: searchRows.length,
    articlePages: articleRows.length,
    trends: trendRows.length,
    contentGaps: gapRows.length
  };
}

function runAllHelpCenterReports() {
  const zendesk = syncZendeskGuideToSheets();
  const ga4 = syncGA4HelpCenterDashboard();
  return {
    ok: true,
    dashboard: 'Dashboard',
    zendesk,
    ga4,
    note: 'Dashboard sheet now contains Zendesk Tracker, GA4 Search Demand, Article Performance, and FAQ workflow metrics.'
  };
}

function getWebAppDashboardMetrics() {
  const trackerRows = readSheetObjectsIfExists_('Tracker');
  const searchRows = readSheetObjectsIfExists_('GA Search Queries');
  const articleRows = readSheetObjectsIfExists_('GA Article Pages');
  const gapRows = readSheetObjectsIfExists_('GA Content Gaps');
  const faqRows = readSheetObjectsIfExists_('FAQ Drafts');
  const statusCounts = groupCount_(trackerRows, 'Status');
  const faqStatusCounts = groupCount_(faqRows, 'Status');
  const queryTotals = aggregateWebSearchRows_(searchRows);
  const articleTotals = aggregateWebArticleRows_(articleRows);
  const weakGaps = gapRows
    .filter((row) => Number(row['Match Confidence'] || 0) < 35)
    .sort((a, b) => Number(b['Search Count'] || 0) - Number(a['Search Count'] || 0));

  const totalVotes = sumBy_(trackerRows, 'Vote Count');
  const totalVoteSum = sumBy_(trackerRows, 'Vote Sum');
  const totalSearches = searchRows.reduce((sum, row) => sum + Number(row['Event Count'] || 0), 0);
  const totalArticleViews = articleRows.reduce((sum, row) => sum + Number(row.Views || 0), 0);
  const topQuery = queryTotals[0] || { label: '-', count: 0, users: 0 };
  const topArticle = articleTotals[0] || { title: '-', views: 0, users: 0 };
  const lastSync = getLastSyncLabel_();

  return {
    ok: true,
    lastSync,
    cards: [
      {
        label: 'Total Articles',
        value: trackerRows.length,
        detail: 'Active ' + (statusCounts.Active || 0) + ' | Promo ' + (statusCounts.Promo || 0)
      },
      {
        label: 'Search Events',
        value: totalSearches,
        detail: queryTotals.length + ' unique queries | Top: ' + topQuery.label
      },
      {
        label: 'Article Views',
        value: totalArticleViews,
        detail: articleTotals.length + ' tracked pages | Top: ' + topArticle.title
      },
      {
        label: 'Content Gaps',
        value: weakGaps.length,
        detail: 'Queries with match confidence below 35'
      },
      {
        label: 'FAQ Drafts',
        value: faqRows.length,
        detail: 'Approved ' + (faqStatusCounts.Approved || 0) + ' | Revision ' + (faqStatusCounts['Revision Needed'] || 0)
      },
      {
        label: 'Helpful Rate',
        value: helpfulPercent_(totalVotes, totalVoteSum) || '0.0%',
        detail: totalVotes + ' total votes'
      }
    ],
    lists: {
      contentStatus: objectEntriesByCount_(statusCounts).slice(0, 6).map(([label, count]) => ({ label, count })),
      faqStatus: objectEntriesByCount_(faqStatusCounts).slice(0, 6).map(([label, count]) => ({ label, count })),
      topQueries: queryTotals.slice(0, 6).map((row) => ({
        label: row.label,
        count: row.count,
        meta: row.users + ' users | ' + row.sessions + ' sessions'
      })),
      contentGaps: weakGaps.slice(0, 6).map((row) => ({
        label: row['Search Query'] || '',
        count: Number(row['Search Count'] || 0),
        meta: 'Confidence ' + Number(row['Match Confidence'] || 0) + ' | ' + (row['Recommended Action'] || '')
      })),
      topArticles: articleTotals.slice(0, 6).map((row) => ({
        label: row.title,
        count: row.views,
        meta: row.users + ' users | ' + row.avgEngagementSeconds + 's avg engagement'
      }))
    }
  };
}

function clearAllSpreadsheetSheets() {
  const ss = getSpreadsheet_();
  if (!ss.getSheetByName('FAQ Drafts')) createFAQDraftTrackerSheet();
  if (!ss.getSheetByName('FAQ Template')) createFAQTemplateSheet();

  const keepSheets = {
    'FAQ Drafts': true,
    'FAQ Template': true
  };
  const deleted = [];
  ss.getSheets().slice().forEach((sheet) => {
    if (keepSheets[sheet.getName()]) return;
    deleted.push(sheet.getName());
    ss.deleteSheet(sheet);
  });

  formatReportSheet_(ss.getSheetByName('FAQ Drafts'), FAQ_DRAFT_HEADERS.length);
  applyFAQDraftStatusDropdown_(ss.getSheetByName('FAQ Drafts'));
  formatReportSheet_(ss.getSheetByName('FAQ Template'), 2);
  ss.setActiveSheet(ss.getSheetByName('FAQ Drafts'));

  return {
    ok: true,
    preservedSheets: ['FAQ Drafts', 'FAQ Template'],
    deletedSheets: deleted.length,
    deletedSheetNames: deleted
  };
}

function syncGA4SearchQueriesToSheet() {
  const searchRows = syncGA4SearchQueriesToSheet_();
  return { ok: true, rows: searchRows.length };
}

function syncZendeskArticlesToFAQMasterDoc() {
  const articles = fetchZendeskGuideArticlesForMaster_();
  const master = getOrCreateFAQMasterDoc_();
  writeFAQMasterFromZendesk_(master, articles);
  return {
    ok: true,
    articles: articles.length,
    masterDocUrl: master.getUrl()
  };
}

function reformatAllSheets() {
  const ss = getSpreadsheet_();
  const sheetNames = [
    'Dashboard',
    'Tracker',
    'Full Content',
    'GA Search Dashboard',
    'GA Search Queries',
    'GA Search Trends',
    'GA Article Pages',
    'GA Content Gaps',
    'FAQ Drafts',
    'FAQ Template',
    'Sync Log'
  ];
  const formatted = [];
  sheetNames.forEach((name) => {
    const sheet = ss.getSheetByName(name);
    if (!sheet || sheet.getLastRow() === 0) return;
    formatReportSheet_(sheet, sheet.getLastColumn());
    formatted.push(name);
  });
  return { ok: true, formatted };
}

function createFAQTemplateSheet() {
  const ss = getSpreadsheet_();
  deleteSheetIfExists_(ss, 'FAQ Guide');
  deleteSheetIfExists_(ss, 'FAQ Prompts');
  writeTemplateSheet_(ss);
  return {
    ok: true,
    sheets: ['FAQ Template'],
    removed: ['FAQ Guide', 'FAQ Prompts']
  };
}

function setupFAQDraftWorkflow() {
  createFAQTemplateSheet();
  createFAQDraftTrackerSheet();
  const master = getOrCreateFAQMasterDoc_();
  return {
    ok: true,
    masterDocUrl: master.getUrl(),
    spreadsheetUrl: getSpreadsheet_().getUrl(),
    sheets: ['FAQ Drafts', 'FAQ Template']
  };
}

function createFAQDraftTrackerSheet() {
  const ss = getSpreadsheet_();
  const sheet = ss.getSheetByName('FAQ Drafts') || ss.insertSheet('FAQ Drafts');
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, FAQ_DRAFT_HEADERS.length).setValues([FAQ_DRAFT_HEADERS]);
  } else {
    ensureHeaders_(sheet, FAQ_DRAFT_HEADERS);
  }
  formatReportSheet_(sheet, FAQ_DRAFT_HEADERS.length);
  applyFAQDraftStatusDropdown_(sheet);
  return { ok: true, sheet: 'FAQ Drafts' };
}

function createFAQDraft(input) {
  input = input || {};
  createFAQDraftTrackerSheet();

  const ss = getSpreadsheet_();
  const sheet = ss.getSheetByName('FAQ Drafts');
  const faqId = nextFAQDraftId_();
  const title = String(input.title || '').trim() || 'FAQ Draft ' + faqId;
  const owner = String(input.owner || '').trim();
  const reviewer = String(input.reviewer || '').trim();
  const source = String(input.source || '').trim();
  const now = formatDateTime_(new Date());

  const doc = DocumentApp.create(title);
  buildFAQDraftDoc_(doc, { faqId, title, owner, reviewer, source, createdAt: now });
  moveDocToDraftFolder_(doc.getId());

  const rowObject = {
    'FAQ ID': faqId,
    Title: title,
    Owner: owner,
    Reviewer: reviewer,
    'Doc URL': doc.getUrl(),
    'Doc ID': doc.getId(),
    Status: 'Draft',
    'Source / Campaign': source,
    'Created At': now,
    'Updated At': now,
    'Reviewed At': '',
    'Added To Master At': '',
    'Slack Review Link': '',
    Notes: ''
  };
  appendObjectRow_(sheet, FAQ_DRAFT_HEADERS, rowObject);
  formatReportSheet_(sheet, FAQ_DRAFT_HEADERS.length);

  return {
    ok: true,
    faqId,
    title,
    docUrl: doc.getUrl(),
    trackerSheet: 'FAQ Drafts'
  };
}

function sendFAQReviewToSlack(faqId) {
  const row = getFAQDraftRow_(faqId);
  const item = row.item;
  const reviewPayload = {
    text: buildFAQReviewText_(item),
    blocks: buildFAQReviewBlocks_(item)
  };
  const result = item.Reviewer
    ? postSlackDmToReviewer_(item.Reviewer, reviewPayload)
    : postSlackWebhook_(reviewPayload);
  updateFAQDraftRow_(row.rowNumber, {
    Status: 'Ready for Review',
    'Updated At': formatDateTime_(new Date()),
    'Slack Review Link': result.channel && result.ts ? result.channel + ':' + result.ts : '',
    Notes: result.ok ? 'Review request sent to Slack' : 'Slack skipped or failed: ' + (result.reason || result.error || '')
  });
  return { ok: true, faqId: item['FAQ ID'], slack: result };
}

function buildFAQReviewText_(item) {
  return [
    '*FAQ Review Request*',
    'ID: ' + item['FAQ ID'],
    'Judul: ' + item.Title,
    'Owner: ' + (item.Owner || '-'),
    'Reviewer: ' + (item.Reviewer || '-'),
    'Link: ' + item['Doc URL'],
    '',
    'Mohon cek mekanisme promo, periode, syarat user, cara klaim, cara redeem, dan wording untuk user.'
  ].join('\n');
}

function buildFAQReviewBlocks_(item) {
  const value = JSON.stringify({
    faqId: item['FAQ ID'],
    secret: getSlackActionSecret_()
  });
  return [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: [
          '*FAQ Review Request*',
          '*ID:* ' + item['FAQ ID'],
          '*Judul:* ' + item.Title,
          '*Owner:* ' + (item.Owner || '-'),
          '*Reviewer:* ' + (item.Reviewer || '-'),
          '',
          'Mohon cek mekanisme promo, periode, syarat user, cara klaim, cara redeem, dan wording untuk user.'
        ].join('\n')
      }
    },
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Approve' },
          style: 'primary',
          action_id: 'approve_faq',
          value: value
        },
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Request Revision' },
          style: 'danger',
          action_id: 'request_faq_revision',
          value: value
        },
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Open Doc' },
          action_id: 'open_faq_doc',
          url: item['Doc URL']
        }
      ]
    }
  ];
}

function sendFAQReviewToSlackLegacy_(faqId) {
  const row = getFAQDraftRow_(faqId);
  const item = row.item;
  const text = [
    '*FAQ Review Request*',
    'ID: ' + item['FAQ ID'],
    'Judul: ' + item.Title,
    'Owner: ' + (item.Owner || '-'),
    'Reviewer: ' + (item.Reviewer || '-'),
    'Link: ' + item['Doc URL'],
    '',
    'Mohon cek mekanisme promo, periode, syarat user, cara klaim, cara redeem, dan wording untuk user.'
  ].join('\n');
  const result = item.Reviewer
    ? postSlackDmToReviewer_(item.Reviewer, { text })
    : postSlackWebhook_({ text });
  updateFAQDraftRow_(row.rowNumber, {
    Status: 'Ready for Review',
    'Updated At': formatDateTime_(new Date()),
    'Slack Review Link': result.channel && result.ts ? result.channel + ':' + result.ts : '',
    Notes: result.ok ? 'Review request sent to Slack' : 'Slack skipped or failed: ' + (result.reason || result.error || '')
  });
  return { ok: true, faqId: item['FAQ ID'], slack: result };
}

function appendFAQDraftToMaster(faqId) {
  const row = getFAQDraftRow_(faqId);
  const item = row.item;
  const status = String(item.Status || '').toLowerCase();
  if (status !== 'approved') {
    throw new Error('FAQ ' + item['FAQ ID'] + ' must be Approved before adding to master. Current status: ' + item.Status);
  }
  const master = appendDraftDocToMaster_(item);
  updateFAQDraftRow_(row.rowNumber, {
    Status: 'Added to Master',
    'Updated At': formatDateTime_(new Date()),
    'Added To Master At': formatDateTime_(new Date()),
    Notes: 'Added to master doc'
  });
  return { ok: true, faqId: item['FAQ ID'], masterDocUrl: master.getUrl() };
}

function syncApprovedFAQDraftsToMaster() {
  createFAQDraftTrackerSheet();
  const sheet = getSpreadsheet_().getSheetByName('FAQ Drafts');
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return { ok: true, added: 0, skipped: 0 };
  const headers = values[0];
  let added = 0;
  let skipped = 0;

  for (let index = 1; index < values.length; index++) {
    const item = rowToObject_(headers, values[index]);
    if (String(item.Status || '').toLowerCase() !== 'approved') {
      skipped++;
      continue;
    }
    appendDraftDocToMaster_(item);
    updateFAQDraftRow_(index + 1, {
      Status: 'Added to Master',
      'Updated At': formatDateTime_(new Date()),
      'Added To Master At': formatDateTime_(new Date()),
      Notes: 'Added to master doc'
    });
    added++;
  }
  return { ok: true, added, skipped };
}

function installFAQApprovedSyncTrigger() {
  removeFAQApprovedSyncTriggers();
  ScriptApp.newTrigger('syncApprovedFAQDraftsToMaster')
    .timeBased()
    .everyMinutes(15)
    .create();
  return { ok: true, trigger: 'syncApprovedFAQDraftsToMaster', interval: '15 minutes' };
}

function removeFAQApprovedSyncTriggers() {
  const triggers = ScriptApp.getProjectTriggers();
  let removed = 0;
  triggers.forEach((trigger) => {
    if (trigger.getHandlerFunction() === 'syncApprovedFAQDraftsToMaster') {
      ScriptApp.deleteTrigger(trigger);
      removed++;
    }
  });
  return { ok: true, removed };
}

function writeZendeskSheets_(articles, sourceLabel) {
  const ss = getSpreadsheet_();
  const syncDate = formatDateTime_(new Date());
  const statusCounts = groupCount_(articles, 'status');
  const sectionCounts = groupCount_(articles, 'section_name');
  const categoryCounts = groupCount_(articles, 'category_name');
  const labelCounts = countCsvValues_(articles, 'labels');
  const promotedCount = articles.filter((item) => item.promoted).length;
  const draftCount = articles.filter((item) => item.draft).length;
  const commentsDisabledCount = articles.filter((item) => item.comments_disabled).length;
  const totalVotes = sumBy_(articles, 'vote_count');
  const totalVoteSum = sumBy_(articles, 'vote_sum');
  const recent = articles.slice().sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at)).slice(0, 10);
  const promo = articles.filter((item) => item.status === 'Promo').sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
  const oldest = articles.slice().sort((a, b) => new Date(a.updated_at) - new Date(b.updated_at)).slice(0, 10);
  const lowHelpful = articles
    .filter((item) => Number(item.vote_count || 0) > 0)
    .sort((a, b) => helpfulPercentNumber_(a.vote_count, a.vote_sum) - helpfulPercentNumber_(b.vote_count, b.vote_sum))
    .slice(0, 10);

  const dashboardRows = [
    ['ZENDESK KNOWLEDGE HUB - DASHBOARD'],
    ['Sync: ' + syncDate + ' - ' + sourceLabel],
    [],
    ['SUMMARY'],
    ['Total Articles', articles.length],
    ['Total Categories', Object.keys(categoryCounts).length],
    ['Total Sections', Object.keys(sectionCounts).length],
    ['Active', statusCounts.Active || 0],
    ['Promo', statusCounts.Promo || 0],
    ['Draft', draftCount || statusCounts.Draft || 0],
    ['Promoted', promotedCount],
    ['Comments Disabled', commentsDisabledCount],
    ['Total Votes', totalVotes],
    ['Helpful', helpfulCount_(totalVotes, totalVoteSum)],
    ['Not Helpful', notHelpfulCount_(totalVotes, totalVoteSum)],
    ['% Helpful', helpfulPercent_(totalVotes, totalVoteSum)],
    [],
    ['ARTICLES BY STATUS'],
    ['Status', 'Count', '% of Total']
  ].concat(
    objectEntriesByCount_(statusCounts).map(([status, count]) => [status, count, percent_(count, articles.length)]),
    [[], ['ARTICLES BY SECTION'], ['Section', 'Count', '% of Total']],
    objectEntriesByCount_(sectionCounts).map(([section, count]) => [section, count, percent_(count, articles.length)]),
    [[], ['ARTICLES BY CATEGORY'], ['Category', 'Count']],
    objectEntriesByCount_(categoryCounts).map(([category, count]) => [category, count]),
    [[], ['TOP LABELS'], ['Label', 'Article Count']],
    objectEntriesByCount_(labelCounts).slice(0, 25).map(([label, count]) => [label, count]),
    [[], ['10 MOST RECENTLY UPDATED'], ['Article Title', 'Section', 'Status', 'First Published', 'Last Updated', 'Last Edited']],
    recent.map((item) => [item.title, item.section_name, item.status, formatDateForSheet_(item.created_at), formatDateForSheet_(item.updated_at), formatDateForSheet_(item.edited_at)]),
    [[], ['ALL PROMO ARTICLES'], ['Article Title', 'Section', 'First Published', 'Last Updated', 'URL']],
    promo.map((item) => [item.title, item.section_name, formatDateForSheet_(item.created_at), formatDateForSheet_(item.updated_at), item.url]),
    [[], ['10 ARTICLES NOT UPDATED FOR THE LONGEST TIME'], ['Article Title', 'Section', 'Status', 'Last Updated', 'Days Since Update']],
    oldest.map((item) => [item.title, item.section_name, item.status, formatDateForSheet_(item.updated_at), daysSince_(item.updated_at)]),
    [[], ['10 LOWEST HELPFULNESS ARTICLES'], ['Article Title', 'Section', 'Vote Count', 'Vote Sum', 'Helpful', 'Not Helpful', '% Helpful']],
    lowHelpful.map((item) => [
      item.title,
      item.section_name,
      Number(item.vote_count || 0),
      Number(item.vote_sum || 0),
      helpfulCount_(item.vote_count, item.vote_sum),
      notHelpfulCount_(item.vote_count, item.vote_sum),
      helpfulPercent_(item.vote_count, item.vote_sum)
    ])
  );
  writeNamedSheet_('Dashboard', dashboardRows, 7);

  const trackerRows = [[
    'No', 'Category', 'Section', 'Article ID', 'Article Title', 'URL', 'Status',
    'Draft', 'Promoted', 'Labels', 'Content Tags', 'Comments Disabled',
    'First Published', 'Last Updated (Zendesk)', 'Last Edited',
    'Vote Count', 'Vote Sum', 'Helpful', 'Not Helpful', '% Helpful',
    'Comments Count', 'Views', 'Notes', 'Full Content'
  ]].concat(articles.map((item, index) => [
    index + 1,
    item.category_name,
    item.section_name,
    item.id,
    item.title,
    item.url,
    item.status,
    item.draft ? 'Yes' : 'No',
    item.promoted ? 'Yes' : 'No',
    item.labels || '',
    item.content_tags || '',
    item.comments_disabled ? 'Yes' : 'No',
    formatDateForSheet_(item.created_at),
    formatDateForSheet_(item.updated_at),
    formatDateForSheet_(item.edited_at),
    Number(item.vote_count || 0),
    Number(item.vote_sum || 0),
    helpfulCount_(item.vote_count, item.vote_sum),
    notHelpfulCount_(item.vote_count, item.vote_sum),
    helpfulPercent_(item.vote_count, item.vote_sum),
    item.comments_count,
    0,
    item.notes || '',
    stripHtml_(item.body)
  ]));
  writeNamedSheet_('Tracker', trackerRows, 24);

  const fullContentRows = [[
    'No', 'Category', 'Section', 'Article ID', 'Article Title', 'URL',
    'Status', 'Labels', 'First Published', 'Last Updated (Zendesk)', 'Last Edited', 'Full Content'
  ]].concat(articles.map((item, index) => [
    index + 1,
    item.category_name,
    item.section_name,
    item.id,
    item.title,
    item.url,
    item.status,
    item.labels || '',
    formatDateForSheet_(item.created_at),
    formatDateForSheet_(item.updated_at),
    formatDateForSheet_(item.edited_at),
    stripHtml_(item.body)
  ]));
  writeNamedSheet_('Full Content', fullContentRows, 12);

  const syncLog = ss.getSheetByName('Sync Log') || ss.insertSheet('Sync Log');
  if (syncLog.getLastRow() === 0) {
    syncLog.appendRow(['Sync Date', 'Article Count', 'Source', 'Notes']);
    syncLog.setFrozenRows(1);
  }
  syncLog.appendRow([syncDate, articles.length, sourceLabel, 'Generated by Apps Script']);
  syncLog.autoResizeColumns(1, 4);
}

function writeTemplateSheet_(ss) {
  const rows = [
    ['Section', 'Content'],
    ['GUIDE', ''],
    ['Purpose', 'Gunakan sheet ini sebagai satu-satunya panduan untuk membuat FAQ baru. Isi resource campaign ke NotebookLM, lalu pakai template dan prompt di bawah untuk menghasilkan draft FAQ.'],
    ['NotebookLM Sources', 'Upload campaign brief, Syarat & Ketentuan, redemption flow, daftar outlet/channel, screenshot user journey, legal/privacy notes, existing FAQ, dan support notes.'],
    ['Rule', 'Gunakan hanya informasi dari source. Jika tidak ada, tulis [Perlu konfirmasi]. Jangan mengarang tanggal, kuota, benefit, outlet, channel, atau aturan promo.'],
    ['Rule', 'Pisahkan cara mendapatkan kupon dan cara menukarkan kupon. Dua hal ini sering tertukar.'],
    ['Rule', 'Tulis untuk user akhir. Hindari istilah internal seperti campaign mechanic, activation flow, atau redemption journey.'],
    ['Master Document Rule', 'Judul artikel boleh menjadi Heading utama. Pertanyaan FAQ cukup bold/style Question agar outline tetap per artikel.'],
    ['Title Format - Promo', 'FAQ [Nama Brand/Produk] [Benefit] di [Channel/Outlet]'],
    ['Title Format - Account', '[Topik akun] pada platform'],
    ['Title Format - Claim', 'Bagaimana cara klaim [nama kupon/program]?'],
    ['Recommended FAQ Order', '1. Promo apa yang sedang berlangsung?'],
    ['Recommended FAQ Order', '2. Kapan periode promo ini berlangsung?'],
    ['Recommended FAQ Order', '3. Siapa yang bisa mengikuti promo ini?'],
    ['Recommended FAQ Order', '4. Produk apa saja yang termasuk dalam promo?'],
    ['Recommended FAQ Order', '5. Di mana promo ini berlaku?'],
    ['Recommended FAQ Order', '6. Bagaimana cara mendapatkan kupon atau kode promo?'],
    ['Recommended FAQ Order', '7. Bagaimana cara menukarkan kupon?'],
    ['Recommended FAQ Order', '8. Apakah screenshot kupon atau barcode bisa digunakan?'],
    ['Recommended FAQ Order', '9. Apakah satu kupon bisa digunakan lebih dari sekali?'],
    ['Recommended FAQ Order', '10. Apakah kupon dapat diuangkan atau digabung dengan promo lain?'],
    ['Recommended FAQ Order', '11. Apa yang harus dilakukan jika mengalami kendala?'],
    ['Recommended FAQ Order', '12. Di mana saya bisa melihat Syarat dan Ketentuan atau Kebijakan Privasi?'],
    ['Review Checklist', 'Judul mudah ditemukan lewat search.'],
    ['Review Checklist', 'Pertanyaan memakai bahasa user.'],
    ['Review Checklist', 'Jawaban tidak mencampur klaim dan redeem.'],
    ['Review Checklist', 'Periode, benefit, syarat peserta, channel penukaran, dan support channel jelas.'],
    ['Review Checklist', 'Tidak ada informasi yang dibuat tanpa source.'],
    ['', ''],
    ['FAQ OUTPUT TEMPLATE', ''],
    ['Title', '# [Judul Artikel FAQ]'],
    ['Metadata', 'Article ID: [Kosong jika belum publish]'],
    ['Metadata', 'URL: [Kosong jika belum publish]'],
    ['Metadata', 'Category: [Promo / Account / Coupon / General / Privacy]'],
    ['Metadata', 'Section: [FAQ Promo / Account Help / Coupon Help / General]'],
    ['Metadata', 'Owner: [Nama PIC atau Perlu konfirmasi]'],
    ['Metadata', 'Status: Draft'],
    ['Metadata', 'Created: [YYYY-MM-DD]'],
    ['Metadata', 'Updated: [YYYY-MM-DD]'],
    ['Summary', '[1-2 kalimat tentang isi artikel. Hapus bagian ini jika tidak perlu.]'],
    ['FAQ Question', '**Promo apa yang sedang berlangsung?**'],
    ['FAQ Answer', '[Jawaban singkat berdasarkan source.]'],
    ['FAQ Question', '**Kapan periode promo ini berlangsung?**'],
    ['FAQ Answer', '[Jawaban dengan tanggal mulai dan akhir. Jika tidak ada, tulis [Perlu konfirmasi].]'],
    ['FAQ Question', '**Siapa yang bisa mengikuti promo ini?**'],
    ['FAQ Answer', '[Jawaban tentang syarat peserta.]'],
    ['FAQ Question', '**Produk apa saja yang termasuk dalam promo?**'],
    ['FAQ Answer', '[Jawaban tentang produk/SKU/varian.]'],
    ['FAQ Question', '**Di mana promo ini berlaku?**'],
    ['FAQ Answer', '[Jawaban tentang outlet, aplikasi, website, atau channel penukaran.]'],
    ['FAQ Question', '**Bagaimana cara mendapatkan kupon atau kode promo?**'],
    ['FAQ Answer', '[Jawaban tentang cara klaim.]'],
    ['FAQ Question', '**Bagaimana cara menukarkan kupon?**'],
    ['FAQ Answer', '[Jawaban tentang cara redeem.]'],
    ['FAQ Question', '**Apakah screenshot kupon atau barcode bisa digunakan?**'],
    ['FAQ Answer', '[Jawaban jelas: boleh/tidak, plus ketentuannya.]'],
    ['FAQ Question', '**Apakah satu kupon bisa digunakan lebih dari sekali?**'],
    ['FAQ Answer', '[Jawaban tentang batas penggunaan.]'],
    ['FAQ Question', '**Apa yang harus dilakukan jika mengalami kendala?**'],
    ['FAQ Answer', '[Jawaban tentang live chat/support/channel bantuan.]'],
    ['Missing Information', '- [Perlu konfirmasi: ...]'],
    ['Risk Notes', '- [Potensi risiko salah paham user / compliance / operational issue]'],
    ['Suggested Zendesk Labels', '- [label_1], [label_2], [label_3]'],
    ['Suggested Search Keywords', '- [keyword user 1], [keyword user 2], [keyword user 3]'],
    ['', ''],
    ['NOTEBOOKLM PROMPTS', ''],
    ['Buat FAQ Baru', 'Gunakan FAQ Template sebagai aturan penulisan dan format output. Berdasarkan semua resource campaign yang tersedia, buat 1 artikel FAQ Help Center untuk user akhir. Gunakan hanya informasi yang ada di source. Jangan mengarang tanggal, benefit, kuota, outlet, channel, atau aturan promo. Jika ada informasi yang tidak ditemukan, tulis [Perlu konfirmasi]. Pisahkan cara mendapatkan kupon dan cara menukarkan kupon. Sertakan Missing Information, Risk Notes, Suggested Zendesk Labels, dan Suggested Search Keywords.'],
    ['Audit FAQ Draft', 'Audit draft FAQ berikut terhadap semua source campaign. Output: 1) apakah siap publish, 2) informasi yang belum didukung source, 3) informasi ambigu, 4) pertanyaan yang sebaiknya ditambah, 5) versi revisi FAQ. Jangan mengarang informasi yang tidak ada di source.'],
    ['Campaign Brief to Zendesk FAQ', 'Ubah campaign brief dan resource pendukung menjadi artikel FAQ Zendesk-ready. Pastikan artikel menjawab promo apa, periode, siapa yang berhak ikut, produk/channel/outlet, cara klaim, cara redeem, aturan screenshot/barcode/kode toko, batas penggunaan kupon, kendala/support, dan Syarat & Ketentuan atau Kebijakan Privasi.'],
    ['Cari Missing Information', 'Berdasarkan semua source, buat daftar informasi yang masih kurang untuk membuat FAQ promo lengkap. Kelompokkan menjadi informasi promo, periode/kuota, eligibility, klaim, redeem, support, legal/T&C/privacy. Untuk setiap item tulis status, source pendukung, dan pertanyaan klarifikasi untuk PIC.'],
    ['Search Keywords Zendesk', 'Berdasarkan artikel FAQ dan resource campaign, buat 20 keyword pendek, 10 keyword berbentuk pertanyaan, variasi typo/bahasa sehari-hari yang relevan, dan label Zendesk yang disarankan.'],
    ['Agent Support Version', 'Buat versi singkat untuk agent support internal: ringkasan promo maksimal 5 bullet, cara klaim, cara redeem, hal yang paling sering bikin user gagal, jawaban cepat untuk kendala, dan informasi yang masih perlu dikonfirmasi.']
  ];
  const sheet = resetSheet_(ss, 'FAQ Template');
  writeRows_(sheet, rows);
  formatReportSheet_(sheet, 2);
  sheet.setColumnWidth(1, 240);
  sheet.setColumnWidth(2, 860);
  sheet.getRange(1, 1, sheet.getLastRow(), 2).setWrap(true);
}

function buildFAQDraftDoc_(doc, data) {
  const body = doc.getBody();
  body.clear();

  body.appendParagraph(data.title).setHeading(DocumentApp.ParagraphHeading.HEADING1);
  body.appendParagraph('FAQ ID: ' + data.faqId);
  body.appendParagraph('Owner: ' + (data.owner || '-'));
  body.appendParagraph('Reviewer: ' + (data.reviewer || '-'));
  body.appendParagraph('Source / Campaign: ' + (data.source || '-'));
  body.appendParagraph('Created: ' + data.createdAt);
  body.appendParagraph('');

  body.appendParagraph('Metadata').setHeading(DocumentApp.ParagraphHeading.HEADING2);
  const table = body.appendTable([
    ['Field', 'Isi'],
    ['Article ID', 'Kosong jika belum publish ke Zendesk'],
    ['URL', 'Kosong jika belum publish ke Zendesk'],
    ['Category', 'Promo / Account / Coupon / General / Privacy'],
    ['Section', 'FAQ Promo / Account Help / Coupon Help / General'],
    ['Status', 'Draft']
  ]);
  table.getCell(0, 0).editAsText().setBold(true);
  table.getCell(0, 1).editAsText().setBold(true);

  body.appendParagraph('Ringkasan').setHeading(DocumentApp.ParagraphHeading.HEADING2);
  body.appendParagraph('[Tulis 1-2 kalimat singkat tentang tujuan artikel ini.]');

  body.appendParagraph('FAQ').setHeading(DocumentApp.ParagraphHeading.HEADING2);
  appendFAQQuestion_(body, 'Promo apa yang sedang berlangsung?', '[Jawaban singkat berdasarkan source.]');
  appendFAQQuestion_(body, 'Kapan periode promo ini berlangsung?', '[Jawaban dengan tanggal mulai dan akhir. Jika tidak ada, tulis [Perlu konfirmasi].]');
  appendFAQQuestion_(body, 'Siapa yang bisa mengikuti promo ini?', '[Jawaban tentang syarat peserta.]');
  appendFAQQuestion_(body, 'Produk apa saja yang termasuk dalam promo?', '[Jawaban tentang produk/SKU/varian.]');
  appendFAQQuestion_(body, 'Di mana promo ini berlaku?', '[Jawaban tentang outlet, aplikasi, website, atau channel penukaran.]');
  appendFAQQuestion_(body, 'Bagaimana cara mendapatkan kupon atau kode promo?', '[Jawaban tentang cara klaim.]');
  appendFAQQuestion_(body, 'Bagaimana cara menukarkan kupon?', '[Jawaban tentang cara redeem.]');
  appendFAQQuestion_(body, 'Apakah screenshot kupon atau barcode bisa digunakan?', '[Jawaban jelas: boleh/tidak, plus ketentuannya.]');
  appendFAQQuestion_(body, 'Apakah satu kupon bisa digunakan lebih dari sekali?', '[Jawaban tentang batas penggunaan.]');
  appendFAQQuestion_(body, 'Apa yang harus dilakukan jika mengalami kendala?', '[Jawaban tentang live chat/support/channel bantuan.]');

  body.appendParagraph('Missing Information').setHeading(DocumentApp.ParagraphHeading.HEADING2);
  body.appendListItem('[Perlu konfirmasi: ...]').setGlyphType(DocumentApp.GlyphType.BULLET);

  body.appendParagraph('Review Checklist').setHeading(DocumentApp.ParagraphHeading.HEADING2);
  [
    '[ ] Judul mudah ditemukan lewat search.',
    '[ ] Periode, benefit, syarat peserta, dan channel penukaran jelas.',
    '[ ] Cara klaim dan cara redeem tidak tertukar.',
    '[ ] Aturan screenshot/barcode/kode toko/kode unik jelas.',
    '[ ] Tidak ada informasi yang dibuat tanpa source.'
  ].forEach((item) => body.appendParagraph(item));

  doc.saveAndClose();
}

function appendFAQQuestion_(body, question, answer) {
  body.appendParagraph(question).editAsText().setBold(true);
  body.appendParagraph(answer);
}

function getOrCreateFAQMasterDoc_() {
  const props = PropertiesService.getScriptProperties();
  const existingId = props.getProperty('FAQ_MASTER_DOC_ID');
  if (existingId) {
    try {
      return DocumentApp.openById(existingId);
    } catch (error) {}
  }

  const doc = DocumentApp.create('Zendesk Knowledge Hub - FAQ Master');
  const body = doc.getBody();
  body.clear();
  body.appendParagraph('Zendesk Knowledge Hub - FAQ Master').setHeading(DocumentApp.ParagraphHeading.TITLE);
  body.appendParagraph('Dokumen master FAQ yang diisi dari draft Google Docs approved.');
  doc.saveAndClose();
  props.setProperty('FAQ_MASTER_DOC_ID', doc.getId());
  moveDocToDraftFolder_(doc.getId());
  return DocumentApp.openById(doc.getId());
}

function appendDraftDocToMaster_(item) {
  const docId = item['Doc ID'];
  if (!docId) throw new Error('Doc ID is missing for FAQ ' + item['FAQ ID']);

  const sourceDoc = DocumentApp.openById(docId);
  const sourceBody = sourceDoc.getBody();
  const masterDoc = getOrCreateFAQMasterDoc_();
  const masterBody = masterDoc.getBody();

  if (masterBody.getNumChildren() > 0) {
    masterBody.appendPageBreak();
  }
  masterBody.appendParagraph(String(item.Title || sourceDoc.getName())).setHeading(DocumentApp.ParagraphHeading.HEADING1);
  masterBody.appendParagraph('Source FAQ ID: ' + item['FAQ ID']);
  masterBody.appendParagraph('Source Doc: ' + item['Doc URL']);
  masterBody.appendParagraph('');

  for (let i = 0; i < sourceBody.getNumChildren(); i++) {
    const child = sourceBody.getChild(i);
    if (i === 0 && child.getType() === DocumentApp.ElementType.PARAGRAPH && child.asParagraph().getText() === item.Title) {
      continue;
    }
    appendCopiedElement_(masterBody, child);
  }

  masterDoc.saveAndClose();
  return masterDoc;
}

function appendCopiedElement_(body, element) {
  const type = element.getType();
  if (type === DocumentApp.ElementType.PARAGRAPH) {
    const paragraph = element.asParagraph();
    if (!paragraph.getText()) {
      body.appendParagraph('');
      return;
    }
    body.appendParagraph(paragraph.copy().asParagraph());
    return;
  }
  if (type === DocumentApp.ElementType.LIST_ITEM) {
    body.appendListItem(element.asListItem().copy().asListItem());
    return;
  }
  if (type === DocumentApp.ElementType.TABLE) {
    body.appendTable(element.asTable().copy().asTable());
    return;
  }
  if (type === DocumentApp.ElementType.PAGE_BREAK) {
    body.appendPageBreak();
  }
}

function fetchZendeskGuideArticlesForMaster_() {
  const subdomain = getProp_('ZENDESK_SUBDOMAIN');
  if (!subdomain) throw new Error('ZENDESK_SUBDOMAIN is missing in Script Properties.');
  const locale = getProp_('ZENDESK_LOCALE', 'id');
  const base = 'https://' + subdomain + '.zendesk.com/api/v2/help_center/' + locale;
  const categories = fetchZendeskPages_(base + '/categories.json?per_page=100', 'categories');
  const sectionLookup = {};
  const categoryLookup = {};

  categories.forEach((category) => {
    categoryLookup[category.id] = category.name;
    const sections = fetchZendeskPages_(base + '/categories/' + category.id + '/sections.json?per_page=100', 'sections');
    sections.forEach((section) => {
      sectionLookup[section.id] = {
        name: section.name,
        categoryName: category.name
      };
    });
  });

  const articles = fetchZendeskPages_(base + '/articles.json?per_page=100', 'articles')
    .filter((article) => !article.draft)
    .map((article) => {
      const section = sectionLookup[article.section_id] || {};
      return {
        id: article.id,
        title: article.title || '',
        url: article.html_url || '',
        category_name: section.categoryName || '',
        section_name: section.name || '',
        labels: arrayToText_(article.label_names),
        created_at: article.created_at || '',
        updated_at: article.updated_at || '',
        edited_at: article.edited_at || '',
        body: article.body || ''
      };
    })
    .sort((a, b) => {
      const categoryCompare = String(a.category_name).localeCompare(String(b.category_name));
      if (categoryCompare) return categoryCompare;
      const sectionCompare = String(a.section_name).localeCompare(String(b.section_name));
      if (sectionCompare) return sectionCompare;
      return String(a.title).localeCompare(String(b.title));
    });

  return articles;
}

function writeFAQMasterFromZendesk_(doc, articles) {
  const body = doc.getBody();
  body.clear();

  body.appendParagraph('Zendesk Knowledge Hub - Articles').setHeading(DocumentApp.ParagraphHeading.TITLE);
  body.appendParagraph('Source: Zendesk Guide API');
  body.appendParagraph('Generated: ' + formatDateTime_(new Date()));
  body.appendParagraph('Total: ' + articles.length + ' articles');
  body.appendParagraph('');
  body.appendParagraph('Daftar Isi').setHeading(DocumentApp.ParagraphHeading.HEADING1);
  articles.forEach((article, index) => {
    body.appendParagraph((index + 1) + '. ' + article.title);
  });

  articles.forEach((article) => {
    body.appendPageBreak();
    body.appendParagraph(article.title).setHeading(DocumentApp.ParagraphHeading.HEADING1);
    appendZendeskArticleMetadata_(body, article);
    appendZendeskArticleBody_(body, article.body);
  });

  doc.saveAndClose();
}

function appendZendeskArticleMetadata_(body, article) {
  const table = body.appendTable([
    ['Field', 'Value'],
    ['Article ID', String(article.id || '')],
    ['URL', article.url || ''],
    ['Category', article.category_name || ''],
    ['Section', article.section_name || ''],
    ['Labels', article.labels || ''],
    ['Created', article.created_at || ''],
    ['Updated', article.updated_at || ''],
    ['Edited', article.edited_at || '']
  ]);
  table.getCell(0, 0).editAsText().setBold(true);
  table.getCell(0, 1).editAsText().setBold(true);
  body.appendParagraph('');
}

function appendZendeskArticleBody_(body, html) {
  const blocks = htmlToMasterBlocks_(html);
  if (!blocks.length) {
    body.appendParagraph('[No content]');
    return;
  }
  blocks.forEach((block) => {
    if (!block.text) return;
    if (block.type === 'question') {
      body.appendParagraph(block.text).editAsText().setBold(true);
    } else if (block.type === 'list') {
      body.appendListItem(block.text).setGlyphType(DocumentApp.GlyphType.BULLET);
    } else {
      body.appendParagraph(block.text);
    }
  });
}

function htmlToMasterBlocks_(html) {
  let value = String(html || '');
  value = value
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|h1|h2|h3|h4|li|tr)\s*>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '\n- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

  return value
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line && line !== '.')
    .map((line) => {
      const isList = /^[-*]\s+/.test(line);
      const text = isList ? line.replace(/^[-*]\s+/, '') : line;
      return {
        type: isList ? 'list' : looksLikeFAQQuestion_(text) ? 'question' : 'paragraph',
        text
      };
    });
}

function looksLikeFAQQuestion_(text) {
  const value = String(text || '').trim();
  return /\?$/.test(value) || /^(Q\s*:|Apa |Apakah |Bagaimana |Kapan |Siapa |Di mana |Dimana |Kenapa |Mengapa |Berapa |Untuk apa )/i.test(value);
}

function moveDocToDraftFolder_(docId) {
  const folderId = getProp_('FAQ_DRAFT_FOLDER_ID');
  if (!folderId) return;
  try {
    const file = DriveApp.getFileById(docId);
    const folder = DriveApp.getFolderById(folderId);
    folder.addFile(file);
    DriveApp.getRootFolder().removeFile(file);
  } catch (error) {}
}

function nextFAQDraftId_() {
  const rows = readSheetObjectsIfExists_('FAQ Drafts');
  let max = 0;
  rows.forEach((row) => {
    const match = String(row['FAQ ID'] || '').match(/FAQ-(\d+)/);
    if (match) max = Math.max(max, Number(match[1]));
  });
  return 'FAQ-' + String(max + 1).padStart(4, '0');
}

function getFAQDraftRow_(faqId) {
  const sheet = getSpreadsheet_().getSheetByName('FAQ Drafts');
  if (!sheet || sheet.getLastRow() < 2) throw new Error('FAQ Drafts sheet is empty.');
  const values = sheet.getDataRange().getValues();
  const headers = values[0];
  const keyIndex = headers.indexOf('FAQ ID');
  const requestedId = String(faqId || '').trim();
  const rowIndex = requestedId
    ? values.findIndex((row, index) => index > 0 && String(row[keyIndex]) === requestedId)
    : values.length - 1;
  if (rowIndex < 1) throw new Error('FAQ draft not found: ' + requestedId);
  return {
    sheet,
    headers,
    rowNumber: rowIndex + 1,
    item: rowToObject_(headers, values[rowIndex])
  };
}

function updateFAQDraftRow_(rowNumber, patch) {
  const sheet = getSpreadsheet_().getSheetByName('FAQ Drafts');
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  Object.keys(patch).forEach((key) => {
    const col = headers.indexOf(key) + 1;
    if (col > 0) sheet.getRange(rowNumber, col).setValue(patch[key]);
  });
  formatReportSheet_(sheet, FAQ_DRAFT_HEADERS.length);
}

function appendObjectRow_(sheet, headers, object) {
  sheet.appendRow(headers.map((header) => object[header] === undefined ? '' : object[header]));
}

function rowToObject_(headers, row) {
  return headers.reduce((obj, header, index) => {
    obj[header] = row[index];
    return obj;
  }, {});
}

function ensureHeaders_(sheet, headers) {
  const current = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getValues()[0];
  const missing = headers.filter((header) => current.indexOf(header) < 0);
  if (!missing.length) return;
  sheet.getRange(1, current.length + 1, 1, missing.length).setValues([missing]);
}

function postSlackWebhook_(payload) {
  const url = getProp_('SLACK_WEBHOOK_URL');
  if (!url) return { ok: false, skipped: true, reason: 'SLACK_WEBHOOK_URL is missing' };
  try {
    const response = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      muteHttpExceptions: true,
      payload: JSON.stringify(payload)
    });
    return {
      ok: response.getResponseCode() < 300,
      code: response.getResponseCode(),
      body: response.getContentText()
    };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}

function handleFAQSlackInteractive_(payload) {
  const action = payload.actions && payload.actions[0];
  if (!action) return json_({ text: 'Action not found.' });
  if (action.action_id === 'open_faq_doc') return json_({ ok: true });

  let value = {};
  try {
    value = JSON.parse(action.value || '{}');
  } catch (error) {
    return json_({ text: 'Invalid action payload.' });
  }

  if (!isValidSlackActionSecret_(value.secret)) {
    return json_({ text: 'Invalid action secret.' });
  }

  const row = getFAQDraftRow_(value.faqId);
  const userLabel = slackUserLabel_(payload.user);
  const now = formatDateTime_(new Date());

  if (action.action_id === 'approve_faq') {
    updateFAQDraftRow_(row.rowNumber, {
      Status: 'Approved',
      'Reviewed At': now,
      'Updated At': now,
      Notes: 'Approved from Slack by ' + userLabel
    });
    return json_({
      replace_original: false,
      text: 'Approved: ' + row.item.Title
    });
  }

  if (action.action_id === 'request_faq_revision') {
    updateFAQDraftRow_(row.rowNumber, {
      Status: 'Revision Needed',
      'Reviewed At': now,
      'Updated At': now,
      Notes: 'Revision requested from Slack by ' + userLabel
    });
    return json_({
      replace_original: false,
      text: 'Revision requested: ' + row.item.Title
    });
  }

  return json_({ text: 'Action ignored.' });
}

function parseSlackInteractivePayload_(e) {
  if (!e) return null;
  if (e.parameter && e.parameter.payload) {
    return JSON.parse(e.parameter.payload);
  }
  if (e.postData && e.postData.contents) {
    try {
      const parsed = JSON.parse(e.postData.contents);
      if (parsed.payload) return JSON.parse(parsed.payload);
      return parsed;
    } catch (error) {
      return null;
    }
  }
  return null;
}

function getSlackActionSecret_() {
  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty('SLACK_ACTION_SECRET');
  if (!secret) {
    secret = Utilities.getUuid();
    props.setProperty('SLACK_ACTION_SECRET', secret);
  }
  return secret;
}

function isValidSlackActionSecret_(secret) {
  return Boolean(secret) && secret === getSlackActionSecret_();
}

function slackUserLabel_(user) {
  if (!user) return 'unknown user';
  return user.username || user.name || user.id || 'unknown user';
}

function postSlackDmToReviewer_(reviewer, payload) {
  const token = getProp_('SLACK_BOT_TOKEN');
  if (!token) return postSlackWebhook_(payload);

  const userId = resolveSlackUserId_(reviewer, token);
  if (!userId) {
    return {
      ok: false,
      skipped: true,
      reason: 'Slack user not found for reviewer: ' + reviewer
    };
  }

  const dm = slackApi_('conversations.open', { users: userId }, token);
  const channelId = dm.channel && dm.channel.id;
  if (!dm.ok || !channelId) {
    return {
      ok: false,
      reason: dm.error || 'DM channel not opened',
      raw: dm
    };
  }

  const message = slackApi_('chat.postMessage', Object.assign({}, payload, {
    channel: channelId
  }), token);
  return {
    ok: Boolean(message.ok),
    channel: message.channel || channelId,
    ts: message.ts || '',
    reason: message.error || '',
    raw: message
  };
}

function resolveSlackUserId_(reviewer, token) {
  const value = String(reviewer || '').trim();
  if (!value) return '';

  const mentionMatch = value.match(/^<@([UW][A-Z0-9]+)>$/i);
  if (mentionMatch) return mentionMatch[1];
  if (/^[UW][A-Z0-9]{6,}$/.test(value)) return value;

  const props = PropertiesService.getScriptProperties();
  const mapKey = 'SLACK_USER_' + value.toLowerCase();
  const mapped = props.getProperty(mapKey);
  if (mapped) return mapped;

  if (value.indexOf('@') < 0) return '';

  const response = UrlFetchApp.fetch('https://slack.com/api/users.lookupByEmail?email=' + encodeURIComponent(value), {
    method: 'get',
    muteHttpExceptions: true,
    headers: {
      Authorization: 'Bearer ' + token
    }
  });
  const body = JSON.parse(response.getContentText() || '{}');
  if (!body.ok || !body.user || !body.user.id) return '';

  props.setProperty(mapKey, body.user.id);
  return body.user.id;
}

function slackApi_(method, payload, token) {
  const response = UrlFetchApp.fetch('https://slack.com/api/' + method, {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: {
      Authorization: 'Bearer ' + token
    },
    payload: JSON.stringify(payload)
  });
  return JSON.parse(response.getContentText() || '{}');
}

function syncGA4SearchQueriesToSheet_() {
  const response = runGA4Report_({
    dateRanges: [{ startDate: getProp_('GA4_START_DATE', '30daysAgo'), endDate: getProp_('GA4_END_DATE', 'today') }],
    dimensions: [
      { name: 'date' },
      { name: 'pagePathPlusQueryString' },
      { name: 'deviceCategory' },
      { name: 'country' }
    ],
    metrics: [
      { name: 'eventCount' },
      { name: 'totalUsers' },
      { name: 'sessions' }
    ],
    dimensionFilter: {
      filter: {
        fieldName: 'eventName',
        stringFilter: { matchType: 'EXACT', value: 'view_search_results' }
      }
    },
    orderBys: [{ metric: { metricName: 'eventCount' }, desc: true }],
    limit: Number(getProp_('GA4_ROW_LIMIT', '10000'))
  });

  const rows = (response.rows || []).map((row) => {
    const dimensions = row.dimensionValues || [];
    const metrics = row.metricValues || [];
    const pagePath = gaValue_(dimensions, 1);
    return {
      date: formatGA4Date_(gaValue_(dimensions, 0)),
      query: extractSearchQueryFromPath_(pagePath),
      locale: extractLocaleFromPath_(pagePath),
      eventCount: Number(gaValue_(metrics, 0) || 0),
      totalUsers: Number(gaValue_(metrics, 1) || 0),
      sessions: Number(gaValue_(metrics, 2) || 0),
      deviceCategory: cleanGAValue_(gaValue_(dimensions, 2)),
      country: cleanGAValue_(gaValue_(dimensions, 3))
    };
  }).filter((row) => row.query);

  const sheetRows = [['Date', 'Search Query', 'Locale', 'Event Count', 'Total Users', 'Sessions', 'Device Category', 'Country']]
    .concat(rows.map((row) => [row.date, row.query, row.locale, row.eventCount, row.totalUsers, row.sessions, row.deviceCategory, row.country]));
  writeNamedSheet_('GA Search Queries', sheetRows, 8);
  return rows;
}

function syncGA4ArticlePagesToSheet_() {
  const response = runGA4Report_({
    dateRanges: [{ startDate: getProp_('GA4_START_DATE', '30daysAgo'), endDate: getProp_('GA4_END_DATE', 'today') }],
    dimensions: [
      { name: 'date' },
      { name: 'pagePathPlusQueryString' },
      { name: 'pageTitle' },
      { name: 'deviceCategory' },
      { name: 'country' }
    ],
    metrics: [
      { name: 'screenPageViews' },
      { name: 'totalUsers' },
      { name: 'sessions' },
      { name: 'userEngagementDuration' },
      { name: 'engagementRate' }
    ],
    dimensionFilter: {
      andGroup: {
        expressions: [
          {
            filter: {
              fieldName: 'pagePathPlusQueryString',
              stringFilter: { matchType: 'CONTAINS', value: '/hc/' }
            }
          },
          {
            notExpression: {
              filter: {
                fieldName: 'pagePathPlusQueryString',
                stringFilter: { matchType: 'CONTAINS', value: '/search' }
              }
            }
          }
        ]
      }
    },
    orderBys: [{ metric: { metricName: 'screenPageViews' }, desc: true }],
    limit: Number(getProp_('GA4_ROW_LIMIT', '10000'))
  });

  const rows = (response.rows || []).map((row) => {
    const dimensions = row.dimensionValues || [];
    const metrics = row.metricValues || [];
    const pagePath = gaValue_(dimensions, 1);
    const views = Number(gaValue_(metrics, 0) || 0);
    const engagementSeconds = Number(gaValue_(metrics, 3) || 0);
    return {
      date: formatGA4Date_(gaValue_(dimensions, 0)),
      pagePath,
      articleId: extractZendeskArticleIdFromPath_(pagePath),
      pageTitle: cleanGAValue_(gaValue_(dimensions, 2)),
      views,
      totalUsers: Number(gaValue_(metrics, 1) || 0),
      sessions: Number(gaValue_(metrics, 2) || 0),
      avgEngagementSeconds: views ? Math.round(engagementSeconds / views) : 0,
      engagementRate: formatRatio_(Number(gaValue_(metrics, 4) || 0)),
      deviceCategory: cleanGAValue_(gaValue_(dimensions, 3)),
      country: cleanGAValue_(gaValue_(dimensions, 4))
    };
  });

  const sheetRows = [[
    'Date', 'Page Path', 'Article ID', 'Article Title', 'Views', 'Total Users', 'Sessions',
    'Avg Engagement Seconds', 'Engagement Rate', 'Device Category', 'Country'
  ]].concat(rows.map((row) => [
    row.date, row.pagePath, row.articleId, row.pageTitle, row.views, row.totalUsers, row.sessions,
    row.avgEngagementSeconds, row.engagementRate, row.deviceCategory, row.country
  ]));
  writeNamedSheet_('GA Article Pages', sheetRows, 11);
  return rows;
}

function generateGA4SearchTrends_(searchRows) {
  const grouped = {};
  searchRows.forEach((row) => {
    if (!grouped[row.date]) grouped[row.date] = { date: row.date, searches: 0, users: 0, sessions: 0, querySet: {} };
    grouped[row.date].searches += row.eventCount;
    grouped[row.date].users += row.totalUsers;
    grouped[row.date].sessions += row.sessions;
    grouped[row.date].querySet[row.query.toLowerCase()] = true;
  });
  const trends = Object.keys(grouped).sort().map((date) => ({
    date,
    searches: grouped[date].searches,
    uniqueQueries: Object.keys(grouped[date].querySet).length,
    users: grouped[date].users,
    sessions: grouped[date].sessions
  }));
  writeNamedSheet_('GA Search Trends', [['Date', 'Search Events', 'Unique Queries', 'Total Users', 'Sessions']]
    .concat(trends.map((row) => [row.date, row.searches, row.uniqueQueries, row.users, row.sessions])), 5);
  return trends;
}

function generateGA4ContentGaps_(searchRows) {
  const queryTotals = aggregateSearchRowsByQuery_(searchRows);
  const articles = getCoverageArticles_();
  const gaps = queryTotals.map((queryRow) => {
    const match = findBestArticleMatch_(queryRow.query, articles);
    return {
      query: queryRow.query,
      searchCount: queryRow.eventCount,
      users: queryRow.totalUsers,
      sessions: queryRow.sessions,
      matchedArticle: match.article ? match.article.title : '',
      confidence: match.score,
      articleStatus: match.article ? match.article.status : '',
      recommendation: recommendationForMatch_(match.score, queryRow.eventCount, match.article)
    };
  }).sort((a, b) => {
    if (a.confidence !== b.confidence) return a.confidence - b.confidence;
    return b.searchCount - a.searchCount;
  });

  const sheetRows = [[
    'Search Query', 'Search Count', 'Total Users', 'Matched Article', 'Match Confidence',
    'Article Status', 'Recommended Action'
  ]].concat(gaps.map((row) => [
    row.query, row.searchCount, row.users, row.matchedArticle, row.confidence, row.articleStatus, row.recommendation
  ]));
  writeNamedSheet_('GA Content Gaps', sheetRows, 7);
  return gaps;
}

function generateMainHelpCenterDashboard_(searchRows, articleRows, gapRows, trendRows) {
  const trackerRows = readSheetObjectsIfExists_('Tracker');
  const faqDraftRows = readSheetObjectsIfExists_('FAQ Drafts');
  const queryTotals = aggregateSearchRowsByQuery_(searchRows);
  const articleTotals = aggregateArticleRows_(articleRows);
  const statusCounts = groupCount_(trackerRows, 'Status');
  const sectionCounts = groupCount_(trackerRows, 'Section');
  const categoryCounts = groupCount_(trackerRows, 'Category');
  const faqStatusCounts = groupCount_(faqDraftRows, 'Status');
  const articleLookup = trackerRows.reduce((acc, row) => {
    const id = String(row['Article ID'] || '');
    if (id) acc[id] = row;
    return acc;
  }, {});

  const totalVotes = sumBy_(trackerRows, 'Vote Count');
  const totalVoteSum = sumBy_(trackerRows, 'Vote Sum');
  const totalSearches = searchRows.reduce((sum, row) => sum + row.eventCount, 0);
  const totalSearchUsers = searchRows.reduce((sum, row) => sum + row.totalUsers, 0);
  const totalSearchSessions = searchRows.reduce((sum, row) => sum + row.sessions, 0);
  const latestTrend = trendRows[trendRows.length - 1] || { searches: 0, uniqueQueries: 0, users: 0, sessions: 0 };
  const topQuery = queryTotals[0] || { query: '-', eventCount: 0 };
  const weakGaps = gapRows.filter((row) => row.confidence < 35);
  const queriesFivePlus = queryTotals.filter((row) => row.eventCount >= 5).length;
  const totalArticleViews = articleTotals.reduce((sum, row) => sum + row.views, 0);
  const totalArticleUsers = articleTotals.reduce((sum, row) => sum + row.totalUsers, 0);
  const totalArticleSessions = articleTotals.reduce((sum, row) => sum + row.sessions, 0);
  const avgArticleEngagement = articleTotals.length
    ? Math.round(articleTotals.reduce((sum, row) => sum + row.avgEngagementSeconds, 0) / articleTotals.length)
    : 0;
  const topArticle = articleTotals[0] || { pageTitle: '-', views: 0 };
  const lowEngagementArticles = articleTotals.filter((row) => row.views >= 5 && row.avgEngagementSeconds < 15);
  const datedTracker = trackerRows.filter((row) => dateSortValue_(row['Last Updated (Zendesk)']));
  const recentTracker = datedTracker.slice().sort((a, b) => dateSortValue_(b['Last Updated (Zendesk)']) - dateSortValue_(a['Last Updated (Zendesk)'])).slice(0, 10);
  const staleTracker = datedTracker.slice().sort((a, b) => dateSortValue_(a['Last Updated (Zendesk)']) - dateSortValue_(b['Last Updated (Zendesk)'])).slice(0, 10);

  const rows = [
    ['ZENDESK KNOWLEDGE HUB - DASHBOARD'],
    ['Generated: ' + formatDateTime_(new Date()) + ' - Zendesk Tracker + GA4 + FAQ Drafts'],
    ['Campaign', getProp_('GA4_CAMPAIGN_NAME', '') || '-'],
    ['GA4 Period', getProp_('GA4_START_DATE', '30daysAgo') + ' to ' + getProp_('GA4_END_DATE', 'today')],
    [],
    ['CONTENT INVENTORY SUMMARY'],
    ['Total Articles', trackerRows.length],
    ['Total Categories', Object.keys(categoryCounts).filter((key) => key !== 'Unknown').length],
    ['Total Sections', Object.keys(sectionCounts).filter((key) => key !== 'Unknown').length],
    ['Active', statusCounts.Active || 0],
    ['Promo', statusCounts.Promo || 0],
    ['Draft', statusCounts.Draft || 0],
    ['Archived', statusCounts.Archived || 0],
    ['Comments Disabled', countYesRows_(trackerRows, 'Comments Disabled')],
    ['Promoted', countYesRows_(trackerRows, 'Promoted')],
    ['Total Votes', totalVotes],
    ['Helpful', helpfulCount_(totalVotes, totalVoteSum)],
    ['Not Helpful', notHelpfulCount_(totalVotes, totalVoteSum)],
    ['% Helpful', helpfulPercent_(totalVotes, totalVoteSum)],
    [],
    ['SEARCH DEMAND SUMMARY'],
    ['Total Search Events', totalSearches],
    ['Unique Search Queries', queryTotals.length],
    ['Total Users Searching', totalSearchUsers],
    ['Search Sessions', totalSearchSessions],
    ['Latest Day Search Events', latestTrend.searches],
    ['Latest Day Unique Queries', latestTrend.uniqueQueries],
    ['Top Query', topQuery.query],
    ['Top Query Event Count', topQuery.eventCount],
    ['Queries >= 5 Searches', queriesFivePlus],
    ['Queries With Low Coverage', weakGaps.length],
    [],
    ['ARTICLE PERFORMANCE SUMMARY'],
    ['Total Article Views', totalArticleViews],
    ['Unique Article Users', totalArticleUsers],
    ['Article Sessions', totalArticleSessions],
    ['Tracked Article Pages', articleTotals.length],
    ['Avg Engagement Seconds', avgArticleEngagement],
    ['Top Article by Views', topArticle.pageTitle],
    ['Top Article Views', topArticle.views],
    ['Low Engagement Articles', lowEngagementArticles.length],
    [],
    ['FAQ WORKFLOW SUMMARY'],
    ['Total FAQ Drafts', faqDraftRows.length],
    ['Draft', faqStatusCounts.Draft || 0],
    ['Ready for Review', faqStatusCounts['Ready for Review'] || 0],
    ['Revision Needed', faqStatusCounts['Revision Needed'] || 0],
    ['Approved', faqStatusCounts.Approved || 0],
    ['Added To Master', faqStatusCounts['Added To Master'] || 0],
    [],
    ['ARTICLES BY STATUS'],
    ['Status', 'Count', '% of Total']
  ].concat(
    objectEntriesByCount_(statusCounts).map(([status, count]) => [status, count, percent_(count, trackerRows.length)]),
    [[], ['ARTICLES BY SECTION'], ['Section', 'Count', '% of Total']],
    objectEntriesByCount_(sectionCounts).map(([section, count]) => [section, count, percent_(count, trackerRows.length)]),
    [[], ['TOP SEARCH DEMAND'], ['Search Query', 'Search Count', 'Total Users', 'Sessions', 'Best Matching Article', 'Coverage Score', 'Recommended Action']],
    gapRows.slice(0, 25).map((row) => [
      row.query,
      row.searchCount,
      row.users,
      row.sessions,
      row.matchedArticle,
      row.confidence,
      row.recommendation
    ]),
    [[], ['POTENTIAL CONTENT GAPS'], ['Search Query', 'Search Count', 'Total Users', 'Best Match', 'Confidence', 'Recommended Action']],
    weakGaps.slice(0, 25).map((row) => [row.query, row.searchCount, row.users, row.matchedArticle, row.confidence, row.recommendation]),
    [[], ['TOP ARTICLE PERFORMANCE'], ['Article Title', 'Article ID', 'Views', 'Total Users', 'Sessions', 'Avg Engagement Seconds', 'Engagement Rate', 'Tracker Status']],
    articleTotals.slice(0, 25).map((row) => [
      row.pageTitle,
      row.articleId,
      row.views,
      row.totalUsers,
      row.sessions,
      row.avgEngagementSeconds,
      row.engagementRate,
      articleLookup[String(row.articleId || '')] ? articleLookup[String(row.articleId || '')].Status : ''
    ]),
    [[], ['LOW ENGAGEMENT ARTICLE PAGES'], ['Article Title', 'Article ID', 'Views', 'Total Users', 'Avg Engagement Seconds', 'Engagement Rate', 'URL']],
    lowEngagementArticles.slice(0, 20).map((row) => [
      row.pageTitle,
      row.articleId,
      row.views,
      row.totalUsers,
      row.avgEngagementSeconds,
      row.engagementRate,
      row.pagePath
    ]),
    [[], ['10 MOST RECENTLY UPDATED'], ['Article Title', 'Section', 'Status', 'Last Updated', 'URL']],
    recentTracker.map((row) => [row['Article Title'], row.Section, row.Status, row['Last Updated (Zendesk)'], row.URL]),
    [[], ['10 ARTICLES NOT UPDATED FOR THE LONGEST TIME'], ['Article Title', 'Section', 'Status', 'Last Updated', 'Days Since Update']],
    staleTracker.map((row) => [row['Article Title'], row.Section, row.Status, row['Last Updated (Zendesk)'], daysSinceSheetDate_(row['Last Updated (Zendesk)'])])
  );

  writeNamedSheet_('Dashboard', rows, 8);
}

function generateGA4SearchDashboard_(searchRows, articleRows, gapRows, trendRows) {
  const queryTotals = aggregateSearchRowsByQuery_(searchRows);
  const articleTotals = aggregateArticleRows_(articleRows);
  const topArticles = articleTotals.slice(0, 20);
  const deviceCounts = aggregateByKey_(searchRows, 'deviceCategory', 'eventCount');
  const countryCounts = aggregateByKey_(searchRows, 'country', 'eventCount');
  const totalSearches = searchRows.reduce((sum, row) => sum + row.eventCount, 0);
  const totalUsers = searchRows.reduce((sum, row) => sum + row.totalUsers, 0);
  const totalSearchSessions = searchRows.reduce((sum, row) => sum + row.sessions, 0);
  const queriesFivePlus = queryTotals.filter((row) => row.eventCount >= 5).length;
  const weakGaps = gapRows.filter((row) => row.confidence < 35);
  const latestTrend = trendRows[trendRows.length - 1] || { searches: 0, uniqueQueries: 0 };
  const topQuery = queryTotals[0] || { query: '-', eventCount: 0 };
  const totalArticleViews = articleTotals.reduce((sum, row) => sum + row.views, 0);
  const totalArticleUsers = articleTotals.reduce((sum, row) => sum + row.totalUsers, 0);
  const totalArticleSessions = articleTotals.reduce((sum, row) => sum + row.sessions, 0);
  const avgArticleEngagement = articleTotals.length
    ? Math.round(articleTotals.reduce((sum, row) => sum + row.avgEngagementSeconds, 0) / articleTotals.length)
    : 0;
  const lowEngagementArticles = articleTotals.filter((row) => row.views >= 5 && row.avgEngagementSeconds < 15).length;
  const topArticle = articleTotals[0] || { pageTitle: '-', views: 0 };
  const campaignName = getProp_('GA4_CAMPAIGN_NAME', '');

  const rows = [
    ['GA HELP CENTER SEARCH DASHBOARD'],
    ['Generated: ' + formatDateTime_(new Date())],
    ['Campaign', campaignName || '-'],
    ['Period', getProp_('GA4_START_DATE', '30daysAgo') + ' to ' + getProp_('GA4_END_DATE', 'today')],
    [],
    ['SUMMARY'],
    ['Total Search Events', totalSearches],
    ['Total Users', totalUsers],
    ['Unique Search Queries', queryTotals.length],
    ['Latest Day Search Events', latestTrend.searches],
    ['Latest Day Unique Queries', latestTrend.uniqueQueries],
    ['Potential Content Gaps', weakGaps.length],
    [],
    ['SEARCH DEMAND SUMMARY'],
    ['Total Search Events', totalSearches],
    ['Unique Search Queries', queryTotals.length],
    ['Total Users Searching', totalUsers],
    ['Search Sessions', totalSearchSessions],
    ['Top Query', topQuery.query],
    ['Top Query Event Count', topQuery.eventCount],
    ['Queries >= 5 Searches', queriesFivePlus],
    ['Queries With Low Coverage', weakGaps.length],
    [],
    ['ARTICLE PERFORMANCE SUMMARY'],
    ['Total Article Views', totalArticleViews],
    ['Unique Article Users', totalArticleUsers],
    ['Article Sessions', totalArticleSessions],
    ['Tracked Article Pages', articleTotals.length],
    ['Avg Engagement Seconds', avgArticleEngagement],
    ['Top Article by Views', topArticle.pageTitle],
    ['Top Article Views', topArticle.views],
    ['Low Engagement Articles', lowEngagementArticles],
    [],
    ['TOP SEARCH DEMAND'],
    ['Search Query', 'Event Count', 'Total Users', 'Sessions', 'Best Matching Article', 'Coverage Score', 'Recommendation']
  ].concat(
    gapRows.slice(0, 25).map((row) => [
      row.query,
      row.searchCount,
      row.users,
      row.sessions,
      row.matchedArticle,
      row.confidence,
      row.recommendation
    ]),
    [[], ['POTENTIAL CONTENT GAPS'], ['Search Query', 'Search Count', 'Best Match', 'Confidence', 'Recommendation']],
    weakGaps.slice(0, 20).map((row) => [row.query, row.searchCount, row.matchedArticle, row.confidence, row.recommendation]),
    [[], ['TOP ARTICLE PAGES'], ['Article Title', 'Article ID', 'Views', 'Total Users', 'Sessions', 'Avg Engagement Seconds', 'Engagement Rate', 'URL']],
    topArticles.map((row) => [row.pageTitle, row.articleId, row.views, row.totalUsers, row.sessions, row.avgEngagementSeconds, row.engagementRate, row.pagePath]),
    [[], ['LOW ENGAGEMENT ARTICLE PAGES'], ['Article Title', 'Article ID', 'Views', 'Total Users', 'Avg Engagement Seconds', 'Engagement Rate', 'URL']],
    articleTotals
      .filter((row) => row.views >= 5 && row.avgEngagementSeconds < 15)
      .slice(0, 20)
      .map((row) => [row.pageTitle, row.articleId, row.views, row.totalUsers, row.avgEngagementSeconds, row.engagementRate, row.pagePath]),
    [[], ['SEARCHES BY DEVICE'], ['Device Category', 'Search Events']],
    objectEntriesByCount_(deviceCounts),
    [[], ['SEARCHES BY COUNTRY'], ['Country', 'Search Events']],
    objectEntriesByCount_(countryCounts).slice(0, 25)
  );
  writeNamedSheet_('GA Search Dashboard', rows, 8);
}

function runGA4Report_(request) {
  const propertyId = getProp_('GA4_PROPERTY_ID');
  if (!propertyId) throw new Error('GA4_PROPERTY_ID is missing in Script Properties.');
  return AnalyticsData.Properties.runReport(request, 'properties/' + propertyId);
}

function fetchZendeskPages_(url, key) {
  const rows = [];
  let nextUrl = url;
  while (nextUrl) {
    const body = zendeskFetchJson_(nextUrl);
    rows.push.apply(rows, body[key] || []);
    nextUrl = body.next_page;
  }
  return rows;
}

function getZendeskArticleCommentsCount_(base, articleId) {
  try {
    return fetchZendeskPages_(base + '/articles/' + articleId + '/comments.json?per_page=100', 'comments').length;
  } catch (error) {
    return 'error';
  }
}

function zendeskFetchJson_(url) {
  const email = getProp_('ZENDESK_EMAIL');
  const token = getProp_('ZENDESK_API_TOKEN');
  const options = { method: 'get', muteHttpExceptions: true, headers: {} };
  if (email && token) {
    options.headers.Authorization = 'Basic ' + Utilities.base64Encode(email + '/token:' + token);
  }
  const response = UrlFetchApp.fetch(url, options);
  if (response.getResponseCode() >= 300) {
    throw new Error('Zendesk fetch failed: ' + response.getResponseCode() + ' ' + response.getContentText());
  }
  return JSON.parse(response.getContentText() || '{}');
}

function getSpreadsheet_() {
  const id = getProp_('SPREADSHEET_ID');
  if (id) return SpreadsheetApp.openById(id);
  return SpreadsheetApp.getActiveSpreadsheet();
}

function writeNamedSheet_(name, rows, columns) {
  const ss = getSpreadsheet_();
  const sheet = resetSheet_(ss, name);
  writeRows_(sheet, rows);
  formatReportSheet_(sheet, columns || (rows[0] ? rows[0].length : 1));
}

function resetSheet_(ss, name) {
  const sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  sheet.clear();
  if (sheet.getFilter()) sheet.getFilter().remove();
  sheet.setHiddenGridlines(true);
  return sheet;
}

function deleteSheetIfExists_(ss, name) {
  const sheet = ss.getSheetByName(name);
  if (sheet && ss.getSheets().length > 1) {
    ss.deleteSheet(sheet);
    return true;
  }
  return false;
}

function writeRows_(sheet, rows) {
  if (!rows.length) return;
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const normalized = rows.map((row) => {
    const copy = row.slice();
    while (copy.length < width) copy.push('');
    return copy;
  });
  sheet.getRange(1, 1, normalized.length, width).setValues(normalized);
}

function formatReportSheet_(sheet, columns) {
  const lastRow = Math.max(sheet.getLastRow(), 1);
  const sheetName = sheet.getName();
  const isDashboard = sheetName === 'Dashboard' || sheetName === 'GA Search Dashboard';
  const isTable = !isDashboard;
  const fullRange = sheet.getRange(1, 1, lastRow, columns);

  if (sheet.getFilter()) sheet.getFilter().remove();
  sheet.setFrozenRows(1);
  sheet.setFrozenColumns(0);
  fullRange
    .setFontFamily('Arial')
    .setFontSize(10)
    .setVerticalAlignment('top')
    .setBorder(true, true, true, true, true, true, '#e5e7eb', SpreadsheetApp.BorderStyle.SOLID)
    .setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);

  sheet.getRange(1, 1, lastRow, columns)
    .setFontColor('#17211d')
    .setBackground('#ffffff');

  if (isDashboard && columns > 1) {
    try {
      sheet.getRange(1, 1, 1, columns).merge();
      sheet.getRange(2, 1, 1, columns).merge();
    } catch (error) {}
    sheet.getRange(1, 1)
      .setFontSize(16)
      .setFontWeight('bold')
      .setFontColor('#00e5a0')
      .setBackground('#0b0d10');
    sheet.getRange(2, 1)
      .setFontColor('#94a3b8')
      .setBackground('#0b0d10')
      .setFontSize(10);
  } else {
    sheet.getRange(1, 1, 1, columns)
      .setBackground('#0b0d10')
      .setFontColor('#00e5a0')
      .setFontWeight('bold');
  }

  if (lastRow > 1) {
    const bodyStartRow = isDashboard ? 3 : 2;
    if (lastRow >= bodyStartRow) {
      sheet.getRange(bodyStartRow, 1, lastRow - bodyStartRow + 1, columns)
      .setFontColor('#17211d')
      .setBackground('#ffffff');
    }
  }

  styleSectionAndHeaderRows_(sheet, columns);
  applySheetSpecificFormats_(sheet, columns);

  if (isTable && lastRow > 1) {
    sheet.getRange(1, 1, lastRow, columns).createFilter();
  }

  if (lastRow > 1) {
    applyBanding_(sheet, columns);
  }

  sheet.autoResizeColumns(1, columns);
  capColumnWidths_(sheet, columns);
}

function styleSectionAndHeaderRows_(sheet, columns) {
  const lastRow = sheet.getLastRow();
  const values = sheet.getRange(1, 1, lastRow, columns).getValues();
  for (let rowIndex = 0; rowIndex < values.length; rowIndex++) {
    const row = values[rowIndex];
    const nonEmpty = row.filter((cell) => cell !== '' && cell !== null);
    const rowNumber = rowIndex + 1;
    if (!nonEmpty.length) {
      sheet.getRange(rowNumber, 1, 1, columns)
        .setBackground('#f8fafc')
        .setBorder(false, false, false, false, false, false);
      sheet.setRowHeight(rowNumber, 10);
      continue;
    }

    const first = String(row[0] || '');
    const looksLikeSection = nonEmpty.length === 1 && first === first.toUpperCase() && first.length > 3;
    if (looksLikeSection && rowNumber > 1) {
      sheet.getRange(rowNumber, 1, 1, columns)
        .setBackground('#e7f5ef')
        .setFontColor('#0f8f63')
        .setFontWeight('bold')
        .setBorder(true, false, true, false, false, false, '#b7dccd', SpreadsheetApp.BorderStyle.SOLID_MEDIUM);
      sheet.setRowHeight(rowNumber, 28);
      continue;
    }

    const nextIsDataHeader = rowIndex > 0 && nonEmpty.length > 1 && row.every((cell) => typeof cell !== 'number');
    if (nextIsDataHeader) {
      sheet.getRange(rowNumber, 1, 1, columns)
        .setBackground('#f1f5f9')
        .setFontColor('#334155')
        .setFontWeight('bold');
    }
  }
}

function applyBanding_(sheet, columns) {
  const name = sheet.getName();
  if (name === 'Dashboard' || name === 'GA Search Dashboard') return;
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;
  for (let row = 2; row <= lastRow; row++) {
    if (row % 2 === 0) {
      sheet.getRange(row, 1, 1, columns).setBackground('#f8fafc');
    }
  }
}

function applySheetSpecificFormats_(sheet, columns) {
  const name = sheet.getName();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;

  if (name === 'Tracker') {
    sheet.setFrozenColumns(4);
    sheet.getRange(1, 1, lastRow, columns).setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);
    sheet.getRange(1, 5, lastRow, 1).setWrap(true);
    sheet.getRange(1, 10, lastRow, 1).setWrap(true);
    sheet.getRange(1, 24, lastRow, 1).setWrap(true);
    sheet.getRange(2, 16, lastRow - 1, 4).setNumberFormat('0');
    sheet.getRange(2, 20, lastRow - 1, 1).setNumberFormat('0.0%');
  }

  if (name === 'Full Content') {
    sheet.setFrozenColumns(4);
    sheet.getRange(1, 12, lastRow, 1).setWrap(true);
  }

  if (name === 'GA Search Queries') {
    sheet.setFrozenColumns(2);
    sheet.getRange(2, 4, lastRow - 1, 3).setNumberFormat('0');
  }

  if (name === 'GA Search Trends') {
    sheet.getRange(2, 2, lastRow - 1, 4).setNumberFormat('0');
  }

  if (name === 'GA Article Pages') {
    sheet.setFrozenColumns(3);
    sheet.getRange(2, 5, lastRow - 1, 4).setNumberFormat('0');
    sheet.getRange(2, 9, lastRow - 1, 1).setNumberFormat('0.0%');
  }

  if (name === 'GA Content Gaps') {
    sheet.setFrozenColumns(2);
    sheet.getRange(2, 2, lastRow - 1, 2).setNumberFormat('0');
    sheet.getRange(2, 4, lastRow - 1, 1).setWrap(true);
    sheet.getRange(2, 7, lastRow - 1, 1).setWrap(true);
  }

  if (name === 'FAQ Drafts') {
    sheet.setFrozenColumns(2);
    sheet.getRange(2, 5, lastRow - 1, 1).setWrap(true);
    sheet.getRange(2, 14, lastRow - 1, 1).setWrap(true);
    applyFAQDraftStatusDropdown_(sheet);
  }
}

function applyFAQDraftStatusDropdown_(sheet) {
  if (!sheet) return;
  const statusColumn = FAQ_DRAFT_HEADERS.indexOf('Status') + 1;
  if (statusColumn < 1) return;
  const rows = Math.max(sheet.getMaxRows() - 1, 1);
  const rule = SpreadsheetApp.newDataValidation()
    .requireValueInList(FAQ_DRAFT_STATUS_OPTIONS, true)
    .setAllowInvalid(false)
    .build();
  sheet.getRange(2, statusColumn, rows, 1).setDataValidation(rule);
  sheet.getRange(1, statusColumn).setNote('Allowed status: ' + FAQ_DRAFT_STATUS_OPTIONS.join(', '));
}

function capColumnWidths_(sheet, columns) {
  const widths = getColumnWidthMap_(sheet.getName());
  for (let col = 1; col <= columns; col++) {
    const target = widths[col] || Math.min(sheet.getColumnWidth(col), 220);
    sheet.setColumnWidth(col, target);
  }
}

function getColumnWidthMap_(sheetName) {
  const common = {};
  if (sheetName === 'Tracker') {
    return {
      1: 52, 2: 150, 3: 170, 4: 110, 5: 360, 6: 320, 7: 110, 8: 80, 9: 95,
      10: 220, 11: 180, 12: 130, 13: 120, 14: 150, 15: 110, 16: 95, 17: 85,
      18: 85, 19: 95, 20: 95, 21: 120, 22: 80, 23: 120, 24: 520
    };
  }
  if (sheetName === 'Full Content') {
    return { 1: 52, 2: 150, 3: 170, 4: 110, 5: 360, 6: 320, 7: 110, 8: 220, 9: 120, 10: 150, 11: 110, 12: 640 };
  }
  if (sheetName === 'GA Search Queries') {
    return { 1: 110, 2: 420, 3: 90, 4: 110, 5: 110, 6: 100, 7: 130, 8: 140 };
  }
  if (sheetName === 'GA Article Pages') {
    return { 1: 110, 2: 360, 3: 110, 4: 360, 5: 90, 6: 110, 7: 95, 8: 160, 9: 120, 10: 130, 11: 140 };
  }
  if (sheetName === 'GA Content Gaps') {
    return { 1: 420, 2: 110, 3: 100, 4: 360, 5: 130, 6: 120, 7: 360 };
  }
  if (sheetName === 'Dashboard' || sheetName === 'GA Search Dashboard') {
    return { 1: 360, 2: 150, 3: 130, 4: 150, 5: 320, 6: 140, 7: 320, 8: 360 };
  }
  if (sheetName === 'FAQ Drafts') {
    return {
      1: 95, 2: 320, 3: 180, 4: 180, 5: 360, 6: 210, 7: 140,
      8: 220, 9: 135, 10: 135, 11: 135, 12: 150, 13: 220, 14: 360
    };
  }
  return common;
}

function getCoverageArticles_() {
  const tracker = readSheetObjectsIfExists_('Tracker');
  if (tracker.length) {
    return tracker.map((row) => ({
      id: row['Article ID'] || '',
      title: row['Article Title'] || '',
      section: row.Section || '',
      category: row.Category || '',
      status: row.Status || '',
      labels: row.Labels || '',
      content: row['Full Content'] || ''
    })).filter((row) => row.title);
  }
  return [];
}

function readSheetObjectsIfExists_(sheetName) {
  const sheet = getSpreadsheet_().getSheetByName(sheetName);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const values = sheet.getDataRange().getValues();
  const headers = values.shift();
  return values.map((row) => headers.reduce((obj, header, index) => {
    obj[header] = row[index];
    return obj;
  }, {}));
}

function aggregateWebSearchRows_(rows) {
  const grouped = {};
  rows.forEach((row) => {
    const label = String(row['Search Query'] || '').trim();
    if (!label) return;
    const key = label.toLowerCase();
    if (!grouped[key]) grouped[key] = { label, count: 0, users: 0, sessions: 0 };
    grouped[key].count += Number(row['Event Count'] || 0);
    grouped[key].users += Number(row['Total Users'] || 0);
    grouped[key].sessions += Number(row.Sessions || 0);
  });
  return Object.keys(grouped).map((key) => grouped[key]).sort((a, b) => b.count - a.count);
}

function aggregateWebArticleRows_(rows) {
  const grouped = {};
  rows.forEach((row) => {
    const title = String(row['Article Title'] || row['Page Path'] || '').trim();
    if (!title) return;
    const key = String(row['Article ID'] || row['Page Path'] || title).toLowerCase();
    if (!grouped[key]) {
      grouped[key] = {
        title,
        articleId: row['Article ID'] || '',
        views: 0,
        users: 0,
        sessions: 0,
        engagementSeconds: 0,
        rows: 0
      };
    }
    grouped[key].views += Number(row.Views || 0);
    grouped[key].users += Number(row['Total Users'] || 0);
    grouped[key].sessions += Number(row.Sessions || 0);
    grouped[key].engagementSeconds += Number(row['Avg Engagement Seconds'] || 0);
    grouped[key].rows += 1;
  });
  return Object.keys(grouped).map((key) => {
    const row = grouped[key];
    row.avgEngagementSeconds = row.rows ? Math.round(row.engagementSeconds / row.rows) : 0;
    return row;
  }).sort((a, b) => b.views - a.views);
}

function getLastSyncLabel_() {
  const sheet = getSpreadsheet_().getSheetByName('Sync Log');
  if (!sheet || sheet.getLastRow() < 2) return '';
  const value = sheet.getRange(sheet.getLastRow(), 1).getValue();
  if (!value) return '';
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return formatDateTime_(value);
  }
  return String(value);
}

function aggregateSearchRowsByQuery_(searchRows) {
  const grouped = {};
  searchRows.forEach((row) => {
    const key = row.query.toLowerCase();
    if (!grouped[key]) grouped[key] = { query: row.query, eventCount: 0, totalUsers: 0, sessions: 0 };
    grouped[key].eventCount += row.eventCount;
    grouped[key].totalUsers += row.totalUsers;
    grouped[key].sessions += row.sessions;
  });
  return Object.keys(grouped).map((key) => grouped[key]).sort((a, b) => b.eventCount - a.eventCount);
}

function aggregateArticleRows_(articleRows) {
  const grouped = {};
  articleRows.forEach((row) => {
    const key = row.articleId || row.pagePath;
    if (!grouped[key]) {
      grouped[key] = {
        articleId: row.articleId,
        pageTitle: row.pageTitle,
        pagePath: row.pagePath,
        views: 0,
        totalUsers: 0,
        sessions: 0,
        engagementTotal: 0,
        engagementRateTotal: 0,
        rows: 0
      };
    }
    grouped[key].views += row.views;
    grouped[key].totalUsers += row.totalUsers;
    grouped[key].sessions += row.sessions;
    grouped[key].engagementTotal += row.avgEngagementSeconds;
    grouped[key].engagementRateTotal += parsePercentNumber_(row.engagementRate);
    grouped[key].rows += 1;
  });
  return Object.keys(grouped).map((key) => {
    const row = grouped[key];
    row.avgEngagementSeconds = row.rows ? Math.round(row.engagementTotal / row.rows) : 0;
    row.engagementRate = row.rows ? (row.engagementRateTotal / row.rows).toFixed(1) + '%' : '';
    return row;
  }).sort((a, b) => b.views - a.views);
}

function aggregateByKey_(rows, key, metricKey) {
  return rows.reduce((acc, row) => {
    const value = row[key] || 'Unknown';
    acc[value] = (acc[value] || 0) + Number(row[metricKey] || 0);
    return acc;
  }, {});
}

function findBestArticleMatch_(query, articles) {
  const queryTokens = tokenizeForMatch_(query);
  if (!queryTokens.length) return { article: null, score: 0 };
  let best = { article: null, score: 0 };
  articles.forEach((article) => {
    const score = matchScore_(
      queryTokens,
      tokenizeForMatch_(article.title),
      tokenizeForMatch_(article.labels),
      tokenizeForMatch_(article.section + ' ' + article.category),
      tokenizeForMatch_(article.content).slice(0, 250)
    );
    if (score > best.score) best = { article, score };
  });
  return best;
}

function matchScore_(queryTokens, titleTokens, labelTokens, sectionTokens, contentTokens) {
  const titleHits = tokenHits_(queryTokens, titleTokens);
  const labelHits = tokenHits_(queryTokens, labelTokens);
  const sectionHits = tokenHits_(queryTokens, sectionTokens);
  const contentHits = tokenHits_(queryTokens, contentTokens);
  return Math.min(100, Math.round((titleHits * 55 + labelHits * 25 + sectionHits * 15 + contentHits * 5) / queryTokens.length));
}

function tokenHits_(needles, haystack) {
  const lookup = haystack.reduce((acc, token) => {
    acc[token] = true;
    return acc;
  }, {});
  return needles.filter((token) => lookup[token]).length;
}

function tokenizeForMatch_(text) {
  const stopwords = {
    dan: true, yang: true, untuk: true, dengan: true, saya: true, kamu: true, kita: true,
    the: true, and: true, for: true, with: true, from: true, this: true, that: true,
    cara: true, bagaimana: true, apa: true, bisa: true, tidak: true, nya: true
  };
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\u024f]+/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 2 && !stopwords[token]);
}

function recommendationForMatch_(score, searchCount, article) {
  if (!article || score < 20) return 'Create new article or add this topic to roadmap';
  if (score < 35) return 'Improve title/tags so users can find the article';
  if (score < 55 && searchCount >= 5) return 'Improve content relevance and add FAQ wording';
  return 'Covered, monitor performance';
}

function normalizeTrackerStatus_(status, text) {
  const raw = String(status || '').toLowerCase();
  const haystack = String(text || '').toLowerCase();
  const promoKeywords = ['sampling', 'promo', 'voucher', 'zero', 'frestea', 'sprite', 'tictac', 'pepsodent', 'sunpride', 'good time', 'coca', 'indomie', 'pizza', 'kopi'];
  if (promoKeywords.some((keyword) => haystack.indexOf(keyword) >= 0)) return 'Promo';
  if (raw === 'draft') return 'Draft';
  if (raw === 'archived') return 'Archived';
  if (raw === 'expired') return 'Expired';
  return 'Active';
}

function countYesRows_(rows, key) {
  return rows.filter((row) => String(row[key] || '').toLowerCase() === 'yes').length;
}

function dateSortValue_(value) {
  const date = parseSheetDate_(value);
  return date ? date.getTime() : 0;
}

function daysSinceSheetDate_(value) {
  const date = parseSheetDate_(value);
  if (!date) return '';
  return Math.floor((new Date() - date) / 86400000);
}

function parseSheetDate_(value) {
  if (!value) return null;
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) return value;
  const text = String(value).trim();
  const slash = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slash) return new Date(Number(slash[3]), Number(slash[2]) - 1, Number(slash[1]));
  const parsed = new Date(text);
  return isNaN(parsed.getTime()) ? null : parsed;
}

function groupCount_(rows, key) {
  return rows.reduce((acc, row) => {
    const value = row[key] || 'Unknown';
    acc[value] = (acc[value] || 0) + 1;
    return acc;
  }, {});
}

function objectEntriesByCount_(object) {
  return Object.keys(object).map((key) => [key, object[key]]).sort((a, b) => b[1] - a[1]);
}

function countCsvValues_(rows, key) {
  return rows.reduce((acc, row) => {
    String(row[key] || '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
      .forEach((value) => {
        acc[value] = (acc[value] || 0) + 1;
      });
    return acc;
  }, {});
}

function sumBy_(rows, key) {
  return rows.reduce((sum, row) => sum + Number(row[key] || 0), 0);
}

function helpfulCount_(voteCount, voteSum) {
  const count = Number(voteCount || 0);
  const sum = Number(voteSum || 0);
  return Math.max(0, Math.round((count + sum) / 2));
}

function notHelpfulCount_(voteCount, voteSum) {
  const count = Number(voteCount || 0);
  const sum = Number(voteSum || 0);
  return Math.max(0, Math.round((count - sum) / 2));
}

function helpfulPercentNumber_(voteCount, voteSum) {
  const count = Number(voteCount || 0);
  if (!count) return 0;
  return helpfulCount_(voteCount, voteSum) / count;
}

function helpfulPercent_(voteCount, voteSum) {
  const count = Number(voteCount || 0);
  if (!count) return '';
  return (helpfulPercentNumber_(voteCount, voteSum) * 100).toFixed(1) + '%';
}

function percent_(count, total) {
  return total ? (count / total * 100).toFixed(1) + '%' : '0.0%';
}

function arrayToText_(value) {
  if (!value) return '';
  if (Array.isArray(value)) return value.join(', ');
  return String(value);
}

function stripHtml_(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractSearchQueryFromPath_(path) {
  if (!path) return '';
  const match = String(path).match(/[?&]query=([^&]+)/);
  if (!match) return '';
  return decodeSearchQuery_(match[1]);
}

function decodeSearchQuery_(value) {
  try {
    return decodeURIComponent(String(value).replace(/\+/g, ' ')).trim();
  } catch (error) {
    return String(value).replace(/\+/g, ' ').trim();
  }
}

function cleanGAValue_(value) {
  if (!value || value === '(not set)') return '';
  return value;
}

function gaValue_(values, index) {
  return values[index] && values[index].value;
}

function extractLocaleFromPath_(path) {
  const match = String(path || '').match(/\/hc\/([^/]+)\//);
  return match ? match[1] : '';
}

function extractZendeskArticleIdFromPath_(path) {
  const match = String(path || '').match(/\/articles\/(\d+)/);
  return match ? match[1] : '';
}

function formatGA4Date_(value) {
  if (!value || String(value).length !== 8) return value || '';
  value = String(value);
  return value.slice(0, 4) + '-' + value.slice(4, 6) + '-' + value.slice(6, 8);
}

function formatDateForSheet_(value) {
  if (!value) return '';
  const date = new Date(value);
  if (isNaN(date.getTime())) return String(value);
  return Utilities.formatDate(date, Session.getScriptTimeZone() || 'Asia/Jakarta', 'dd/MM/yyyy');
}

function formatDateTime_(value) {
  return Utilities.formatDate(new Date(value), Session.getScriptTimeZone() || 'Asia/Jakarta', 'dd/MM/yyyy HH:mm');
}

function daysSince_(value) {
  if (!value) return '';
  const date = new Date(value);
  if (isNaN(date.getTime())) return '';
  return Math.floor((new Date() - date) / 86400000);
}

function formatRatio_(value) {
  if (!value) return '';
  return (value * 100).toFixed(1) + '%';
}

function parsePercentNumber_(value) {
  const number = Number(String(value || '').replace('%', ''));
  return isNaN(number) ? 0 : number;
}

function getProp_(key, fallback) {
  return PropertiesService.getScriptProperties().getProperty(key) || fallback || '';
}

function json_(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
