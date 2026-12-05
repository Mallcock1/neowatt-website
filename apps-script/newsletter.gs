/**
 * NEOWATT newsletter: sign-up, confirmation, unsubscribe and sending.
 *
 * This runs in the Apps Script project attached to the sign-up sheet. The copy in the
 * website repository (apps-script/newsletter.gs) is the source: change it there, paste
 * the whole file here, then Deploy > Manage deployments > edit > Version: New version.
 * That keeps the web app address the website posts to. "New deployment" would change it.
 *
 * Sending the newsletter needs the Gmail service: in the editor, Services > + > Gmail API.
 */

/********* CONFIG *********/
const SHEET_NAME = 'Sheet1'; // the tab that holds the list
const HEADER_ROW = 1;
const SITE_URL = 'https://neowatt.co.uk';
// This script's own web app address: the same one the website posts to (src/main.js)
const WEB_APP_URL =
  'https://script.google.com/macros/s/AKfycbwp6yVhEvSS5paW-viO8SgCOGNKb2QHhi27FByRXu7LCUHovFD1-ND59oTq7-cRG76EbA/exec';
const SENDER_NAME = 'NEOWATT';
// Most confirmation emails sent in a day. A flood of bogus sign-ups stops here, rather
// than emailing strangers from our domain and using up the day's sending allowance.
const MAX_CONFIRMATIONS_PER_DAY = 50;
// Someone who signs up again without having confirmed gets a fresh email only after this
const RESEND_AFTER_HOURS = 24;
// Sign-ups never confirmed are deleted after this long
const DELETE_UNCONFIRMED_AFTER_DAYS = 30;
// Apps Script stops a run at six minutes. Sending stops short of that and says how many
// are left; running it again carries on.
const SEND_TIME_LIMIT_MS = 4.5 * 60 * 1000;

/********* WORDING (draft: replace with your own) *********/
const TEXT = {
  confirmSubject: 'Confirm your NEOWATT updates',
  // {{link}} becomes the personal confirmation link
  confirmBody: [
    'Thanks for signing up for updates from NEOWATT.',
    'Please confirm your email address by opening this link:',
    '{{link}}',
    'If you did not sign up, ignore this email and you will not hear from us again.'
  ],
  // Added to the end of a newsletter that has no {{unsubscribe}} in it
  footer: 'You are receiving this because you signed up for updates at neowatt.co.uk.',
  unsubscribeLabel: 'Unsubscribe'
};

/********* THE SHEET *********/
// One row per address. Unsubscribed rows are kept: they are the record of who not to email.
const HEADERS = [
  'Timestamp',
  'Email',
  'Status', // pending, confirmed or unsubscribed
  'Token', // the secret in that person's confirm and unsubscribe links
  'Source', // where on the site they signed up
  'Confirmation sent',
  'Confirmed',
  'Unsubscribed',
  'Last newsletter', // subject of the last one sent to them
  'Last sent',
  'Send ref' // the Gmail draft that was sent, so a run that stopped part-way can carry on
];
const COL = {
  TIMESTAMP: 1,
  EMAIL: 2,
  STATUS: 3,
  TOKEN: 4,
  SOURCE: 5,
  CONFIRM_SENT: 6,
  CONFIRMED: 7,
  UNSUBSCRIBED: 8,
  LAST_SUBJECT: 9,
  LAST_SENT: 10,
  SEND_REF: 11
};

// Starts with a letter or digit, so that no address is read by the sheet as a formula
const EMAIL_RE = /^[a-z0-9][a-z0-9._%+-]*@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const TOKEN_RE = /^[a-f0-9]{64}$/;
const SOURCE_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/********* WEB APP: called by the website *********/
function doPost(e) {
  try {
    const params = (e && e.parameter) || {};
    // A mail provider's own Unsubscribe button posts straight to the link in the email's
    // header, with the details in the address rather than the body
    if (params.action === 'unsubscribe' && params.token) return _json(_unsubscribe(params.token));

    let data;
    try {
      data = JSON.parse((e && e.postData && e.postData.contents) || '{}') || {};
    } catch (err) {
      return _json({ result: 'error', message: 'bad request' });
    }
    switch (data.action || 'subscribe') {
      case 'subscribe':
        return _json(_subscribe(data));
      case 'confirm':
        return _json(_confirm(data.token));
      case 'unsubscribe':
        return _json(_unsubscribe(data.token));
      default:
        return _json({ result: 'error', message: 'unknown action' });
    }
  } catch (err) {
    console.error(err);
    return _json({ result: 'error', message: 'server error' });
  }
}

/** Visiting the address in a browser: a health check, or the way on from an email header's link */
function doGet(e) {
  const params = (e && e.parameter) || {};
  if (params.action === 'unsubscribe' && TOKEN_RE.test(params.token || '')) {
    return HtmlService.createHtmlOutput(
      '<p style="font-family:sans-serif"><a target="_top" href="' +
        _unsubscribeLink(params.token) +
        '">Continue to unsubscribe from NEOWATT updates</a></p>'
    );
  }
  return ContentService.createTextOutput('NEOWATT sign-up endpoint is live (POST expected).').setMimeType(
    ContentService.MimeType.TEXT
  );
}

/**
 * Sign-up. The reply is the same whether the address is new, waiting or already on the
 * list, so the form cannot be used to find out who subscribes.
 */
function _subscribe(data) {
  if (data.website) return { result: 'ok' }; // the hidden field only a bot fills in
  const email = _normalizeEmail(data.email);
  if (email.length > 254 || !EMAIL_RE.test(email)) return { result: 'error', message: 'invalid email' };
  const source = SOURCE_RE.test(String(data.source || '')) ? String(data.source) : '';

  return _withLock(() => {
    const sheet = _sheet();
    const found = _rows(sheet).find((r) => r.email === email);
    const now = new Date();
    if (found && found.status === 'confirmed') return { result: 'ok' };
    if (found && found.status === 'pending' && found.confirmSent instanceof Date) {
      if (now - found.confirmSent < RESEND_AFTER_HOURS * 3600 * 1000) return { result: 'ok' };
    }
    if (!_takeConfirmationSlot()) return { result: 'error', message: 'busy' };

    // Email first: if it cannot be sent, nothing is recorded and the form says so
    const token = (found && found.token) || _newToken();
    _sendConfirmation(email, token);
    if (found) {
      // Back from unsubscribed, or asking again: consent starts afresh
      sheet.getRange(found.row, COL.STATUS, 1, 2).setValues([['pending', token]]);
      sheet.getRange(found.row, COL.CONFIRM_SENT).setValue(now);
    } else {
      sheet.appendRow([now, email, 'pending', token, source, now, '', '', '', '', '']);
    }
    return { result: 'ok' };
  });
}

function _confirm(token) {
  token = String(token || '').trim();
  if (!TOKEN_RE.test(token)) return { result: 'error', message: 'invalid link' };
  return _withLock(() => {
    const sheet = _sheet();
    const found = _rows(sheet).find((r) => r.token === token);
    if (!found) return { result: 'error', message: 'invalid link' };
    // An old confirmation link does not undo an unsubscribe
    if (found.status === 'unsubscribed') return { result: 'error', message: 'unsubscribed' };
    if (found.status === 'pending') {
      sheet.getRange(found.row, COL.STATUS).setValue('confirmed');
      sheet.getRange(found.row, COL.CONFIRMED).setValue(new Date());
    }
    return { result: 'ok' };
  });
}

function _unsubscribe(token) {
  token = String(token || '').trim();
  if (!TOKEN_RE.test(token)) return { result: 'error', message: 'invalid link' };
  return _withLock(() => {
    const sheet = _sheet();
    const found = _rows(sheet).find((r) => r.token === token);
    if (!found) return { result: 'error', message: 'invalid link' };
    if (found.status !== 'unsubscribed') {
      sheet.getRange(found.row, COL.STATUS).setValue('unsubscribed');
      sheet.getRange(found.row, COL.UNSUBSCRIBED).setValue(new Date());
    }
    return { result: 'ok' };
  });
}

function _sendConfirmation(email, token) {
  const link = SITE_URL + '/newsletter/?confirm=' + token;
  const lines = TEXT.confirmBody;
  MailApp.sendEmail({
    to: email,
    subject: TEXT.confirmSubject,
    name: SENDER_NAME,
    body: lines.map((line) => line.replace('{{link}}', link)).join('\n\n'),
    htmlBody: lines
      .map((line) => '<p>' + _escapeHtml(line).replace('{{link}}', '<a href="' + link + '">' + link + '</a>') + '</p>')
      .join('')
  });
}

/** Counts today's confirmation emails; false once the day's limit is reached */
function _takeConfirmationSlot() {
  const props = PropertiesService.getScriptProperties();
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  let tally = {};
  try {
    tally = JSON.parse(props.getProperty('confirmations') || '{}') || {};
  } catch (err) {
    tally = {};
  }
  const count = tally.day === today ? tally.count : 0;
  if (count >= MAX_CONFIRMATIONS_PER_DAY) return false;
  props.setProperty('confirmations', JSON.stringify({ day: today, count: count + 1 }));
  return true;
}

/********* MENU: used from the sheet *********/
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Newsletter')
    .addItem('Send test to me', 'sendTestToMe')
    .addItem('Send to all confirmed', 'sendToAllConfirmed')
    .addSeparator()
    .addItem('Set up sheet (run once)', 'setUpSheet')
    .addItem('Delete old unconfirmed sign-ups', 'deleteOldUnconfirmed')
    .addToUi();
}

/** Adds the columns, and marks everyone already on the list as confirmed. Safe to run again. */
function setUpSheet() {
  const ui = SpreadsheetApp.getUi();
  try {
    const changed = _withLock(() => _ensureColumns(_sheet()));
    ui.alert('The sheet is set up. ' + changed + ' existing row(s) were filled in.');
  } catch (err) {
    ui.alert(err.message);
  }
}

function deleteOldUnconfirmed() {
  const ui = SpreadsheetApp.getUi();
  try {
    const removed = _withLock(() => _deleteOldUnconfirmed(_sheet()));
    ui.alert(removed + ' unconfirmed sign-up(s) older than ' + DELETE_UNCONFIRMED_AFTER_DAYS + ' days were deleted.');
  } catch (err) {
    ui.alert(err.message);
  }
}

function sendTestToMe() {
  _askForPermissions();
  const ui = SpreadsheetApp.getUi();
  try {
    const draft = _pickDraft(ui);
    if (!draft) return;
    const me = Session.getActiveUser().getEmail();
    // Your own links work if you are on the list; otherwise the test carries a dummy one
    const mine = _rows(_sheet()).find((r) => r.email === _normalizeEmail(me));
    _sendNewsletter(me, me, draft, (mine && mine.token) || 'test');
    ui.alert('Test sent to ' + me + '.');
  } catch (err) {
    ui.alert(err.message);
  }
}

function sendToAllConfirmed() {
  _askForPermissions();
  const ui = SpreadsheetApp.getUi();
  try {
    const sheet = _sheet();
    _withLock(() => {
      _ensureColumns(sheet);
      _deleteOldUnconfirmed(sheet);
    });
    const draft = _pickDraft(ui);
    if (!draft) return;

    const confirmed = _rows(sheet).filter((r) => r.status === 'confirmed');
    let todo = confirmed.filter((r) => r.sendRef !== draft.id);
    const already = confirmed.length - todo.length;
    if (!todo.length) {
      ui.alert('Everyone confirmed has already been sent this draft.');
      return;
    }
    const quota = MailApp.getRemainingDailyQuota();
    let note = already ? '\n\n' + already + ' have already been sent it and will be skipped.' : '';
    if (todo.length > quota) {
      note += "\n\nToday's sending allowance covers " + quota + ' of them. Run this again tomorrow for the rest.';
      todo = todo.slice(0, quota);
    }
    if (!todo.length) {
      ui.alert("Today's sending allowance is used up. Run this again tomorrow.");
      return;
    }
    const go = ui.alert(
      'Send to all confirmed',
      'Send "' + draft.subject + '" to ' + todo.length + ' subscriber(s)?' + note,
      ui.ButtonSet.YES_NO
    );
    if (go !== ui.Button.YES) return;

    const me = Session.getActiveUser().getEmail();
    const started = Date.now();
    let sent = 0;
    const failed = [];
    let stopped = '';
    for (const r of todo) {
      if (Date.now() - started > SEND_TIME_LIMIT_MS) {
        stopped = 'Stopped at the time limit.';
        break;
      }
      // Read the row again: it may have unsubscribed, or moved, since the list was read
      const live = sheet.getRange(r.row, COL.EMAIL, 1, 2).getValues()[0];
      if (_normalizeEmail(live[0]) !== r.email || _status(live[1]) !== 'confirmed') continue;
      try {
        _sendNewsletter(me, r.email, draft, r.token);
        sheet.getRange(r.row, COL.LAST_SUBJECT, 1, 3).setValues([[draft.subject, new Date(), draft.id]]);
        sent++;
      } catch (err) {
        failed.push(r.email + ': ' + err.message);
        if (failed.length >= 5) {
          stopped = 'Stopped after 5 failures.';
          break;
        }
      }
    }
    const left = todo.length - sent - failed.length;
    ui.alert(
      'Sent to ' +
        sent +
        '.' +
        (failed.length ? '\n\nFailed:\n' + failed.join('\n') : '') +
        (stopped ? '\n\n' + stopped + ' ' + left + ' not yet sent: run this again to carry on.' : '')
    );
  } catch (err) {
    ui.alert(err.message);
  }
}

/**
 * Google lets the permissions this script needs be granted one at a time, so one can have
 * been left unticked (reading Gmail drafts, say). This stops the run and shows Google's
 * permission screen again if any is missing, rather than failing half-way with an error.
 */
function _askForPermissions() {
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
}

/** Asks which Gmail draft to send. Null (after saying why) if it cannot be used. */
function _pickDraft(ui) {
  if (typeof Gmail === 'undefined') {
    ui.alert('Add the Gmail service first: in the script editor, Services > + > Gmail API > Add.');
    return null;
  }
  const answer = ui.prompt('Newsletter', 'Subject of the Gmail draft to send:', ui.ButtonSet.OK_CANCEL);
  if (answer.getSelectedButton() !== ui.Button.OK) return null;
  const wanted = answer.getResponseText().trim().toLowerCase();
  if (!wanted) return null;
  const matches = GmailApp.getDrafts().filter((d) => d.getMessage().getSubject().trim().toLowerCase() === wanted);
  if (matches.length !== 1) {
    ui.alert(
      matches.length
        ? matches.length + ' drafts have that subject. Delete the spare ones and try again.'
        : 'No draft in your Gmail has that subject.'
    );
    return null;
  }
  const message = matches[0].getMessage();
  // The draft exactly as Gmail holds it, pictures and attachments included
  const body = _parseMime(message.getRawContent(), true);
  if (!_hasText(body)) {
    ui.alert('This draft has no text in it.');
    return null;
  }
  return { id: matches[0].getId(), subject: message.getSubject().trim(), body: body };
}

/**
 * One person's copy. The draft is sent as Gmail built it, so pasted pictures and
 * attachments arrive as written. Only the text is touched, to put in that person's
 * unsubscribe link, and the headers are our own: the draft's To, Cc and Bcc are not used.
 */
function _sendNewsletter(from, to, draft, token) {
  const link = _unsubscribeLink(token);
  const raw =
    [
      'From: ' + _encodeHeader(SENDER_NAME) + ' <' + from + '>',
      'To: ' + to,
      'Subject: ' + _encodeHeader(draft.subject),
      'MIME-Version: 1.0',
      'List-Unsubscribe: <' + WEB_APP_URL + '?action=unsubscribe&token=' + token + '>',
      'List-Unsubscribe-Post: List-Unsubscribe=One-Click'
    ].join('\r\n') +
    '\r\n' +
    _renderMime(draft.body, (kind, text) => _personalise(kind, text, link));
  Gmail.Users.Messages.send({ raw: Utilities.base64EncodeWebSafe(raw) }, 'me');
}

function _unsubscribeLink(token) {
  return SITE_URL + '/newsletter/?unsubscribe=' + token;
}

/**
 * Puts the link wherever the text says {{unsubscribe}}: as the address of a link, or as
 * a word. Text that does not mention it gets a footer with the link. `kind` is 'html'
 * or 'plain': an email carries the same words both ways.
 */
function _personalise(kind, text, link) {
  const mark = '(?:\\{\\{|%7B%7B)\\s*unsubscribe\\s*(?:\\}\\}|%7D%7D)';
  const mentioned = new RegExp(mark, 'i').test(text);
  if (kind === 'html') {
    const anchor = '<a href="' + link + '">' + _escapeHtml(TEXT.unsubscribeLabel) + '</a>';
    if (!mentioned) {
      return text + '<p style="margin-top:32px;font-size:12px;color:#666666">' + _escapeHtml(TEXT.footer) + ' ' + anchor + '</p>';
    }
    return text
      .replace(new RegExp('href="[^"]*' + mark + '[^"]*"', 'gi'), 'href="' + link + '"')
      .replace(new RegExp(mark, 'gi'), anchor);
  }
  if (!mentioned) return text + '\n\n' + TEXT.footer + '\n' + TEXT.unsubscribeLabel + ': ' + link;
  // In angle brackets, so that whatever is written straight after it (a full stop, the *
  // Gmail puts round italics) is not taken as part of the link
  return text.replace(new RegExp('<?(?:https?://)?' + mark + '/?>?', 'gi'), '<' + link + '>');
}

/********* THE DRAFT AS AN EMAIL *********/
// An email is a tree. A "multipart" holds other parts, divided by a boundary line: the
// text as plain and as HTML, the pictures shown in it, the attachments. The draft is read
// into that tree once. Each copy is then written out again with the text parts changed
// and every other part exactly as it was.

/**
 * Reads raw email text into { type, parts, boundary } for a multipart,
 * { kind, text } for the plain or HTML words, or { head, body } for anything else.
 * `top` is the whole message, whose own headers (From, Date and so on) are dropped.
 */
function _parseMime(raw, top) {
  const text = String(raw).replace(/\r?\n/g, '\r\n');
  const cut = text.indexOf('\r\n\r\n');
  const head = cut < 0 ? text : text.slice(0, cut);
  const body = cut < 0 ? '' : text.slice(cut + 4);
  // A long header runs over several lines, the later ones indented
  const field = (name) => {
    const found = new RegExp('(?:^|\\r\\n)(' + name + ':[^\\r\\n]*(?:\\r\\n[ \\t][^\\r\\n]*)*)', 'i').exec(head);
    return found ? found[1] : '';
  };
  const flat = (name) => field(name).replace(/\r\n[ \t]+/g, ' ').replace(/^[^:]*:\s*/, '');
  const contentType = flat('Content-Type') || 'text/plain';
  const type = contentType.split(';')[0].trim().toLowerCase();

  if (type.indexOf('multipart/') === 0) {
    const boundary = (/boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(contentType) || []).slice(1).join('');
    if (!boundary) throw new Error('This draft could not be read (a part has no boundary).');
    const line = new RegExp(
      '(?:^|\\r\\n)--' + boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(--)?[ \\t]*(?=\\r\\n|$)',
      'g'
    );
    const parts = [];
    let from = -1;
    let found;
    while ((found = line.exec(body))) {
      if (from >= 0) parts.push(_parseMime(body.slice(from, found.index), false));
      if (found[1]) break;
      from = line.lastIndex + 2; // past the line break that ends the boundary line
    }
    return { head: top ? field('Content-Type') : head, boundary: boundary, parts: parts };
  }

  const attached = /^attachment/i.test(flat('Content-Disposition'));
  if ((type === 'text/plain' || type === 'text/html') && !attached) {
    const encoding = flat('Content-Transfer-Encoding').trim().toLowerCase();
    const charset = (/charset\s*=\s*"?([^";\s]+)/i.exec(contentType) || [])[1] || 'UTF-8';
    let words = body;
    if (encoding === 'base64') {
      words = Utilities.newBlob(Utilities.base64Decode(body.replace(/\s+/g, ''))).getDataAsString(charset);
    } else if (encoding === 'quoted-printable') {
      words = Utilities.newBlob(_decodeQuotedPrintable(body)).getDataAsString(charset);
    }
    // Without the blank line Gmail leaves at the end, so that a footer follows on directly
    return { kind: type === 'text/html' ? 'html' : 'plain', text: words.replace(/\s+$/, '') };
  }
  return { head: head, body: body };
}

/** Whether the tree has any words in it to send */
function _hasText(node) {
  if (node.parts) return node.parts.some(_hasText);
  return node.kind !== undefined && node.text.trim() !== '';
}

/** Writes the tree out as email text, passing the words through `edit(kind, text)` */
function _renderMime(node, edit) {
  if (node.parts) {
    const inside = node.parts.map((part) => '--' + node.boundary + '\r\n' + _renderMime(part, edit));
    return node.head + '\r\n\r\n' + inside.join('\r\n') + '\r\n--' + node.boundary + '--\r\n';
  }
  if (node.kind !== undefined) {
    return [
      'Content-Type: text/' + node.kind + '; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      Utilities.base64Encode(edit(node.kind, node.text), Utilities.Charset.UTF_8).replace(/.{76}(?=.)/g, '$&\r\n')
    ].join('\r\n');
  }
  return node.head + '\r\n\r\n' + node.body;
}

/** Quoted-printable (=E2=9C=93, and = at the end of a line to join it to the next) as bytes */
function _decodeQuotedPrintable(text) {
  const joined = text.replace(/=[ \t]*\r\n/g, '');
  const bytes = [];
  for (let i = 0; i < joined.length; i++) {
    const hex = joined.charAt(i) === '=' ? joined.substr(i + 1, 2) : '';
    if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
      const value = parseInt(hex, 16);
      bytes.push(value > 127 ? value - 256 : value); // Apps Script bytes run from -128 to 127
      i += 2;
    } else {
      bytes.push(joined.charCodeAt(i) & 127);
    }
  }
  return bytes;
}

/** A header value: as it is when plain, otherwise as encoded words short enough to fold */
function _encodeHeader(text) {
  if (/^[A-Za-z0-9 .,!?'&:;()\/-]*$/.test(text)) return text;
  const chars = Array.from(text);
  const words = [];
  for (let i = 0; i < chars.length; i += 10) {
    const chunk = chars.slice(i, i + 10).join('');
    words.push('=?UTF-8?B?' + Utilities.base64Encode(chunk, Utilities.Charset.UTF_8) + '?=');
  }
  return words.join('\r\n ');
}

/********* HELPERS *********/
function _sheet() {
  const sheet = SpreadsheetApp.getActive().getSheetByName(SHEET_NAME);
  if (!sheet) throw new Error('Missing sheet: ' + SHEET_NAME);
  return sheet;
}

function _withLock(work) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    return work();
  } finally {
    lock.releaseLock();
  }
}

/** A row from before these columns existed has no status: it counts as confirmed */
function _status(cell) {
  return String(cell || '').trim().toLowerCase() || 'confirmed';
}

/** Every row that has an address, as { row, email, status, token, confirmSent, sendRef } */
function _rows(sheet) {
  const last = sheet.getLastRow();
  if (last <= HEADER_ROW) return [];
  const values = sheet.getRange(HEADER_ROW + 1, 1, last - HEADER_ROW, HEADERS.length).getValues();
  const rows = [];
  values.forEach((v, i) => {
    const email = _normalizeEmail(v[COL.EMAIL - 1]);
    if (!email) return;
    rows.push({
      row: HEADER_ROW + 1 + i,
      email: email,
      status: _status(v[COL.STATUS - 1]),
      token: String(v[COL.TOKEN - 1] || '').trim(),
      timestamp: v[COL.TIMESTAMP - 1],
      confirmSent: v[COL.CONFIRM_SENT - 1],
      sendRef: String(v[COL.SEND_REF - 1] || '').trim()
    });
  });
  return rows;
}

/**
 * Heads columns C onwards, and gives every existing row a status (confirmed) and a token.
 * Refuses if those columns are being used for something else. Returns the rows it filled in.
 */
function _ensureColumns(sheet) {
  const width = HEADERS.length;
  const have = sheet.getMaxColumns();
  if (have < width) sheet.insertColumnsAfter(have, width - have);
  const rowsBelow = Math.max(sheet.getLastRow() - HEADER_ROW, 0);
  const head = sheet.getRange(HEADER_ROW, 1, 1, width).getValues()[0];
  const values = rowsBelow ? sheet.getRange(HEADER_ROW + 1, 1, rowsBelow, width).getValues() : [];
  for (let c = COL.STATUS - 1; c < width; c++) {
    const title = String(head[c] || '').trim();
    const letter = String.fromCharCode(65 + c);
    if (title && title.toLowerCase() !== HEADERS[c].toLowerCase()) {
      throw new Error('Column ' + letter + ' is headed "' + title + '". Columns C to K must be free for the newsletter.');
    }
    if (!title && values.some((v) => String(v[c]).trim() !== '')) {
      throw new Error('Column ' + letter + ' has something in it. Columns C to K must be free for the newsletter.');
    }
  }
  sheet.getRange(HEADER_ROW, COL.STATUS, 1, width - 2).setValues([HEADERS.slice(2)]);

  let changed = 0;
  values.forEach((v) => {
    if (!_normalizeEmail(v[COL.EMAIL - 1])) return;
    let touched = false;
    if (!String(v[COL.STATUS - 1]).trim()) {
      v[COL.STATUS - 1] = 'confirmed';
      if (!String(v[COL.SOURCE - 1]).trim()) v[COL.SOURCE - 1] = 'existing list';
      touched = true;
    }
    if (!String(v[COL.TOKEN - 1]).trim()) {
      v[COL.TOKEN - 1] = _newToken();
      touched = true;
    }
    if (touched) changed++;
  });
  if (changed) {
    sheet.getRange(HEADER_ROW + 1, COL.STATUS, values.length, 3).setValues(values.map((v) => v.slice(2, 5)));
  }
  return changed;
}

/** Deletes pending rows whose confirmation went out too long ago. Returns how many. */
function _deleteOldUnconfirmed(sheet) {
  const cutoff = Date.now() - DELETE_UNCONFIRMED_AFTER_DAYS * 24 * 3600 * 1000;
  const old = _rows(sheet).filter((r) => {
    const since = r.confirmSent instanceof Date ? r.confirmSent : r.timestamp;
    return r.status === 'pending' && since instanceof Date && since.getTime() < cutoff;
  });
  // From the bottom up, so that deleting one row does not move the others
  old.reverse().forEach((r) => sheet.deleteRow(r.row));
  return old.length;
}

function _newToken() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

function _normalizeEmail(raw) {
  return String(raw || '').trim().toLowerCase().replace(/\u200B/g, ''); // strip zero-width chars
}

function _escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function _json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
