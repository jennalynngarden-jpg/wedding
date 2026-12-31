/* ============================================
   Wedding RSVP - Google Apps Script Backend
   ============================================

   SETUP INSTRUCTIONS:
   1. Create a Google Spreadsheet with two sheets (tabs):
      - "GuestList" with columns: guestId, partyId, displayName, relationship, hasResponded
      - "Responses" with columns: timestamp, partyId, guestId, guestName, attending, mealChoice, dietaryRestrictions, songRequest, submittedBy, specialSong, email, rsvpCode, emailStatus, photoIds
        (rsvpCode, emailStatus, and photoIds are filled in automatically)
   2. Create a Google Drive folder for photo uploads
   3. Replace SPREADSHEET_ID and PHOTO_FOLDER_ID below with your actual IDs
   4. Deploy: Deploy > New deployment > Web app
      - Execute as: Me
      - Who has access: Anyone
   5. Copy the deployment URL into js/rsvp.js

   COLUMN LAYOUT (GuestList):
     A: guestId            (e.g., G001)
     B: partyId             (e.g., P001 — shared by members of the same household)
     C: displayName         (e.g., "Georgia Garden")
     D: relationship        ("adult" or "child")
     E: hasResponded        (FALSE — set to TRUE automatically on submission)
     F: side                ("bride" or "groom")
     G: partnershipStatus   ("married", "partner", or empty)
     H: rehearsalDinner     (TRUE or FALSE — invited to rehearsal dinner)

   SEARCH BEHAVIOR:
     Guests with relationship "adult" can be found by typing at least part of
     their first and last name (small typos are OK). Children are excluded:
     parents RSVP for them via the party selection step.

   PRIVACY:
     Anyone can open this script's web address, so nothing here may return the
     whole guest list. See "Keeping the guest list private" below before
     adding anything that returns names.
   ============================================ */

var SPREADSHEET_ID = '1UWNgZ3LOkx_Ap1auSwHL5WbsllE7Rpj6i70Qo7oUhrc';
var GUEST_SHEET = 'GuestList';
var RESPONSE_SHEET = 'Responses';
var PHOTO_FOLDER_ID = '17E0PNTgr66PecYd1_YTK4s1q2ZTy-EyM';

/* Registry sheets:
   - REGISTRY_SHEET "Registry" columns (row 1 = headers):
       A id | B name | C description | D link | E image | F price | G reserved
     Only A (any unique id) and D (the product link) are required — the script
     fetches the title, description, photo, and price from the product page
     automatically and refreshes them daily so prices stay current.
     B, C, E, and F are optional OVERRIDES: fill one in to use your own
     wording/photo/price instead of the fetched one.
     G (reserved) is managed automatically.
     Columns H–L are the fetched-metadata cache — the script maintains them;
     don't edit them by hand.
   - PURCHASES_SHEET "RegistryPurchases" columns:
       A timestamp | B itemId | C itemName | D buyerName | E buyerEmail | F note
     This is written automatically — it's your thank-you-note list. */
var REGISTRY_SHEET = 'Registry';
var PURCHASES_SHEET = 'RegistryPurchases';
/* DONATIONS_SHEET "Donations" is written automatically when a guest records a
   charitable donation — columns: A timestamp | B charity | C name | D amount |
   E note. It's your thank-you-note list for donations. */
var DONATIONS_SHEET = 'Donations';

/* Confirmation emails (sent after each RSVP):
   - EMAIL_FROM must be set up in this Google account's Gmail as a
     "Send mail as" address (Gmail settings > Accounts and Import).
   - Each RSVP gets a private link code, saved in column L of the Responses
     tab. The email's button opens RSVP_PAGE_URL?code=... so guests can
     finish the optional questions, or update a "can't make it" RSVP. */
var EMAIL_FROM = 'jennaliam2027@gmail.com';
var EMAIL_NAME = 'Jenna & Liam';
var RSVP_PAGE_URL = 'https://jennaliam.info/rsvp.html';
// A smaller copy of the website's oak crest, sized for emails
var EMAIL_CREST_URL = 'https://jennaliam.info/images/oak-crest-email.png';
var CODE_COLUMN = 12;  // Responses column L: rsvpCode
var STATUS_COLUMN = 13;  // Responses column M: emailStatus ("pending" or "sent")
// For guests who are coming, the email waits until they finish (or skip) the
// optional questions, so it only mentions them if they're still unanswered.
// If they leave the page instead, a timer sends it after this many minutes.
var PENDING_EMAIL_MINUTES = 15;

// Deadlines for changing an RSVP (Pacific time):
//   - who's coming (switching between yes and no): until the end of May 24, 2027
//     (the RSVP deadline)
//   - dinner choices and optional answers: until the end of July 14, 2027
//     (10 days before the wedding, when final numbers go to the venue)
var ATTENDANCE_DEADLINE = new Date('2027-05-25T07:00:00Z');  // midnight after May 24, Pacific
var EDIT_DEADLINE = new Date('2027-07-15T07:00:00Z');        // midnight after July 14, Pacific

// Responses column N: the guest's photos (Drive file IDs, separated by commas),
// kept on the first row of each RSVP, so their Your RSVP page can show them
var PHOTOS_COLUMN = 14;

// Guest map pins live in their own spreadsheet ("GuestPins" tab):
//   A timestamp | B name | C lat | D lng | E pinId | F rsvpCode | G removeKey | H city
// F and G are filled in automatically: they link a pin to the RSVP that added
// it, so only that guest can move or remove it (from their Your RSVP page).
var PINS_SPREADSHEET_ID = '1f6kn6VXJiKXJVi_WfWhq_LcBbkMKu2GDKpH62Gvknjs';
var PINS_SHEET = 'GuestPins';

// Jenna & Liam get an email about every new RSVP and every change. Their
// addresses are NOT in this file (it's public on GitHub): they're saved in
// Project Settings > Script properties, as NOTIFY_EMAILS (comma-separated).
var SHEET_URL = 'https://docs.google.com/spreadsheets/d/' + SPREADSHEET_ID + '/edit';

/* ---------- Web App Entry Points ---------- */

function doGet(e) {
  var action = e.parameter.action;

  if (action === 'warmUp') {
    guestIndex();
    return jsonResponse({ success: true });
  }
  if (action === 'searchGuests') {
    return searchGuests(e.parameter.query);
  }
  if (action === 'getParty') {
    return getParty(e.parameter.guestId);
  }
  if (action === 'getRsvpByCode') {
    return getRsvpByCode(e.parameter.code);
  }
  if (action === 'rsvpLinkHint') {
    return rsvpLinkHint(openId(e.parameter.guestId));
  }
  if (action === 'getPins') {
    return getPins();
  }
  if (action === 'addPin') {
    return addPin(e.parameter);
  }
  if (action === 'removePin') {
    return removePin(e.parameter);
  }
  if (action === 'getAttendees') {
    return getAttendees(e.parameter.code);
  }
  if (action === 'getPhotos') {
    return getPhotos();
  }
  if (action === 'getRegistry') {
    return getRegistry();
  }

  return jsonResponse({ error: 'Unknown action' });
}

function doPost(e) {
  var data = openIds(JSON.parse(e.postData.contents));
  var action = data.action;

  if (action === 'submitRsvp') {
    return submitRsvp(data);
  }
  if (action === 'submitExtras') {
    return submitExtras(data);
  }
  if (action === 'sendConfirmation') {
    return sendConfirmation(data);
  }
  if (action === 'uploadPhoto') {
    return uploadPhoto(data);
  }
  if (action === 'updateRsvp') {
    return updateRsvp(data);
  }
  if (action === 'updateAnswers') {
    return updateRsvp(data);
  }
  if (action === 'removePhoto') {
    return removePhoto(data);
  }
  if (action === 'sendRsvpLink') {
    return sendRsvpLink(data);
  }
  if (action === 'markPurchased') {
    return markPurchased(data);
  }
  if (action === 'recordDonation') {
    return recordDonation(data);
  }
  if (action === 'submitStaySurvey') {
    return submitStaySurvey(data);
  }

  return jsonResponse({ error: 'Unknown action' });
}

/* ---------- Keeping the guest list private ---------- */
// This script's web address is public, so these rules keep anyone from using
// it to collect our guest list:
//   1. The RSVP page never gets the whole list. It sends what a guest typed,
//      and gets back only the people who match (see searchGuests).
//   2. Guest and party IDs are numbered in order (G001, G002...), so they'd be
//      easy to guess. The page only ever sees them with a signature on the
//      end that only this script can make, and IDs without one are refused.
//   3. "Who's coming" needs the private code of an RSVP that's a yes.
//   4. If there are far more searches than usual, partial names and typos stop
//      working for a few hours (full names still do), and we get an email.

// The secret used to sign IDs. It's made the first time it's needed and kept
// in Project Settings > Script properties, not in this (public) file.
var idSecret = null;
function getIdSecret() {
  if (idSecret) return idSecret;
  var props = PropertiesService.getScriptProperties();
  idSecret = props.getProperty('ID_SECRET');
  if (idSecret) return idSecret;
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);  // so two visits at once don't each make one
  try {
    idSecret = props.getProperty('ID_SECRET');
    if (!idSecret) {
      idSecret = Utilities.getUuid() + Utilities.getUuid();
      props.setProperty('ID_SECRET', idSecret);
    }
  } finally {
    lock.releaseLock();
  }
  return idSecret;
}

// "G001" becomes "G001~" plus a 22-character signature
function signId(id) {
  var bytes = Utilities.computeHmacSha256Signature(String(id), getIdSecret());
  return id + '~' + Utilities.base64EncodeWebSafe(bytes).slice(0, 22);
}

// Turns a signed ID back into a plain one. Stops with an error if the
// signature is missing or wrong. (It has to be an error, not a normal answer:
// the page counts any normal answer to an RSVP as "saved".)
function openId(signed) {
  var id = String(signed || '').split('~')[0];
  if (!id || signId(id) !== signed) throw new Error('Bad ID');
  return id;
}

// Turns every signed ID in something the page sent back into a plain one
function openIds(data) {
  ['partyId', 'submittedBy', 'guestId'].forEach(function (key) {
    if (data[key] !== undefined) data[key] = openId(data[key]);
  });
  if (data.guestIds) data.guestIds = data.guestIds.map(openId);
  (data.guests || []).forEach(function (g) { g.guestId = openId(g.guestId); });
  return data;
}

// The guest list, kept in this script's private short-term memory so a search
// doesn't have to open the spreadsheet (which takes about half a second). The
// 10-minute timer refreshes it, so changes typed into the GuestList tab can
// take up to 10 minutes to show up in search. New RSVPs show up right away.
var GUEST_INDEX_KEY = 'guestIndex';
var GUEST_INDEX_SECONDS = 20 * 60;

function guestIndex(refresh) {
  var cache = CacheService.getScriptCache();
  var saved = refresh ? null : cache.get(GUEST_INDEX_KEY);
  if (saved) return JSON.parse(saved);

  var data = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(GUEST_SHEET).getDataRange().getValues();
  var guests = [];
  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    if (!row[0]) continue;  // skip blank rows
    guests.push({
      guestId: signId(row[0]),                       // Column A
      partyId: signId(row[1]),                       // Column B
      displayName: String(row[2]),                   // Column C
      relationship: String(row[3]).toLowerCase(),    // Column D
      hasResponded: row[4] === true || String(row[4]).toUpperCase() === 'TRUE',    // Column E
      partnershipStatus: row[6] || '',               // Column G
      rehearsalDinner: row[7] === true || String(row[7]).toUpperCase() === 'TRUE'  // Column H
    });
  }
  try {
    cache.put(GUEST_INDEX_KEY, JSON.stringify(guests), GUEST_INDEX_SECONDS);
  } catch (err) {
    console.error('Guest list not kept in memory: ' + err);  // searches still work, just slower
  }
  return guests;
}

// Call after changing the GuestList tab, so the next search reads it fresh
function forgetGuestIndex() {
  SpreadsheetApp.flush();
  CacheService.getScriptCache().remove(GUEST_INDEX_KEY);
}

// Counts searches in 6-hour blocks. Past the limit, returns true, which means
// "full names only" until the next block. Several guests searching at the same
// moment can be counted as one, so the limit is approximate.
var SEARCH_LIMIT = 600;

function tooManySearches() {
  var cache = CacheService.getScriptCache();
  var block = Math.floor(new Date().getTime() / (6 * 3600 * 1000));
  var count = Number(cache.get('searches_' + block) || 0) + 1;
  cache.put('searches_' + block, String(count), 6 * 3600);
  if (count <= SEARCH_LIMIT) return false;
  if (!cache.get('searchAlert_' + block)) {
    cache.put('searchAlert_' + block, 'sent', 6 * 3600);
    try {
      notifyCouple(buildCoupleEmail({
        subject: 'Lots of guest searches on the wedding website',
        heading: 'Lots of guest searches',
        intro: 'There have been more than ' + SEARCH_LIMIT + ' guest searches on the RSVP page in the last few hours. ' +
          'That could be a busy day, or someone trying to collect names from our guest list. ' +
          'For the next few hours, guests need to type their full first and last name to find their invitation.'
      }));
    } catch (err) {
      console.error('Search alert failed: ' + err);
    }
  }
  return true;
}

/* ---------- Matching names ---------- */

// "Zoë O’Brien-Hale Jr." becomes ["zoe", "obrien", "hale"]: lowercase, with
// accents, apostrophes, and endings like "Jr." taken off, so small
// differences in how someone types their name don't matter
function nameWords(name) {
  var words = String(name || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f'’‘`.]/g, '')
    .split(/[\s,\-–—&()"“”\/]+/).filter(Boolean);
  while (words.length > 2 && /^(jr|sr|ii|iii|iv)$/.test(words[words.length - 1])) words.pop();
  return words;
}

// Every way to split a name into a first and last part. "Mary Ann Smith"
// could be Mary + Ann Smith or Mary Ann + Smith. Both are tried, and so is
// each first or middle name on its own.
function nameSplits(words) {
  var splits = [];
  for (var k = 1; k < words.length; k++) {
    var last = words.slice(k).join('');
    splits.push({ first: words.slice(0, k).join(''), last: last });
    if (k > 1) {
      for (var i = 0; i < k; i++) splits.push({ first: words[i], last: last });
    }
  }
  return splits;
}

// How many typos apart two words are: a letter missing, added, changed, or
// swapped with its neighbor each count as one
function typoCount(a, b) {
  var d = [];
  for (var i = 0; i <= a.length; i++) {
    d[i] = [i];
    for (var j = 1; j <= b.length; j++) {
      if (i === 0) { d[i][j] = j; continue; }
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

// How well one typed word matches one real word:
// 3 = the same, 2 = the start of it, 1 = a typo or two away, 0 = no match
function wordMatch(typed, real, isFirstName) {
  if (typed === real) return 3;
  if (typed.length >= 2 && real.indexOf(typed) === 0) return 2;
  // "Jennifer" typed for a guest we have as "Jenn"
  if (isFirstName && real.length >= 3 && typed.indexOf(real) === 0) return 2;
  if (typed.length >= 4 && real.length >= 4 && Math.abs(typed.length - real.length) <= 2 &&
      typoCount(typed, real) <= (real.length >= 8 ? 2 : 1)) return 1;
  return 0;
}

// How well what someone typed matches a guest's name (same 0 to 3 scale).
// It takes a bit of both the first and last name (at least 2 letters of each
// and 6 in all, unless it's the whole name), so nobody can list our guests by
// searching for a few letters at a time.
function nameMatch(typedName, realName) {
  var typed = nameWords(typedName), real = nameWords(realName);
  if (!typed.length || !real.length) return 0;
  if (typed.join('') === real.join('')) return 3;
  var best = 0;
  nameSplits(typed).forEach(function (t) {
    nameSplits(real).forEach(function (r) {
      var score = Math.min(wordMatch(t.first, r.first, true), wordMatch(t.last, r.last, false));
      if (score < 3 && t.first.length + t.last.length < 6) score = 0;
      best = Math.max(best, score);
    });
  });
  return best;
}

/* ---------- GET: Search Guests ---------- */
// Finds adults by at least part of their first and last name. Guests who
// already RSVPed are included and flagged, so the page can offer to email
// them a link to their RSVP. For everyone else, their party comes along too,
// so the next screen opens without another trip to Google.

function searchGuests(query) {
  var words = nameWords(String(query || '').slice(0, 100));
  if (!words.length || words.join('').length < 3) return jsonResponse({ guests: [] });
  // One word can only match a guest whose whole name is one word, so it can't
  // be used to collect names, and isn't counted
  var fullNamesOnly = words.length > 1 && tooManySearches();

  var guests = guestIndex();
  var strong = [], typos = [];
  guests.forEach(function (g) {
    if (g.relationship === 'child' || g.relationship === 'plusone') return;
    if (/^guest$|\+1$/i.test(g.displayName.trim())) return;  // a +1 without a name yet
    var score = nameMatch(words.join(' '), g.displayName);
    if (score === 3 || (score === 2 && !fullNamesOnly)) strong.push(g);
    else if (score === 1 && !fullNamesOnly) typos.push(g);
  });

  // Only guess at typos if nothing matches as typed
  var found = strong.length ? strong : typos;
  return jsonResponse({
    guests: found.map(function (g) {
      var result = {
        guestId: g.guestId,
        partyId: g.partyId,
        displayName: g.displayName,
        hasResponded: g.hasResponded
      };
      if (!g.hasResponded) result.party = partyOf(guests, g);
      return result;
    })
  });
}

/* ---------- GET: Get Party Members ---------- */

function partyOf(guests, guest) {
  return {
    partyId: guest.partyId,
    partnershipStatus: guest.partnershipStatus,
    members: guests.filter(function (g) { return g.partyId === guest.partyId; }).map(function (g) {
      return {
        guestId: g.guestId,
        displayName: g.displayName,
        relationship: g.relationship,
        hasResponded: g.hasResponded,  // lets the "Who's RSVPing today?" step show who's already done
        rehearsalDinner: g.rehearsalDinner
      };
    })
  };
}

function getParty(guestId) {
  var guests = guestIndex();
  var guest = guests.filter(function (g) { return g.guestId === guestId; })[0];
  return jsonResponse(guest ? partyOf(guests, guest) : { error: 'Guest not found' });
}

/* ---------- POST: Submit RSVP ---------- */

function submitRsvp(data) {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var responseSheet = ss.getSheetByName(RESPONSE_SHEET);
  var guestSheet = ss.getSheetByName(GUEST_SHEET);
  // The page makes this RSVP's private code before sending (used in the
  // confirmation email's link). If an RSVP with this code is already saved,
  // this is a repeat (a backup copy, or the guest tapping Submit again after
  // a slow connection), so we don't save it twice. The lock makes two copies
  // arriving at the same moment wait their turn.
  var code = /^[a-f0-9]{16,64}$/.test(data.code || '') ? data.code : Utilities.getUuid().replace(/-/g, '');
  var anyoneComing;
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var existing = responseSheet.getRange(1, CODE_COLUMN, responseSheet.getLastRow(), 1).getValues();
    for (var c = 0; c < existing.length; c++) {
      if (existing[c][0] === code) return jsonResponse({ success: true, code: code });
    }
    anyoneComing = saveNewRsvp(data, code, responseSheet, guestSheet);
    forgetGuestIndex();
  } finally {
    lock.releaseLock();
  }

  // "Can't make it" RSVPs get their email right away. RSVPs with someone
  // coming wait for the optional questions (the page calls sendConfirmation,
  // or the timer sends it). If sending fails, the RSVP is still saved.
  if (!anyoneComing) {
    try {
      sendConfirmationForCode(code, false);
    } catch (err) {
      console.error('RSVP email failed: ' + err);
    }
  }

  // Let Jenna & Liam know (if this fails, the RSVP is still saved)
  try {
    notifyNewRsvp(data);
  } catch (err) {
    console.error('New RSVP notification failed: ' + err);
  }

  return jsonResponse({ success: true, code: code });
}

// Saves a new RSVP (called by submitRsvp once it knows it isn't a repeat).
// Returns whether anyone on it is coming.
function saveNewRsvp(data, code, responseSheet, guestSheet) {
  var guestData = guestSheet.getDataRange().getValues();
  var timestamp = new Date();
  if (!responseSheet.getRange(1, CODE_COLUMN).getValue()) {
    responseSheet.getRange(1, CODE_COLUMN).setValue('rsvpCode');  // add the headers once
  }
  if (!responseSheet.getRange(1, STATUS_COLUMN).getValue()) {
    responseSheet.getRange(1, STATUS_COLUMN).setValue('emailStatus');
  }

  // Is anyone on this RSVP coming? (Decides when the email goes out.)
  var anyoneComing = data.guests.some(function (g) { return g.attending && g.attending !== 'no'; });

  for (var i = 0; i < data.guests.length; i++) {
    var g = data.guests[i];
    responseSheet.appendRow([
      timestamp,
      data.partyId,
      g.guestId,
      g.guestName,
      g.attending,
      g.mealChoice || '',
      g.dietaryRestrictions || '',
      g.songRequest || '',
      data.submittedBy,
      data.specialSong || '',  // Column J: special song (for married/partnered guests)
      data.email || '',        // Column K: email address
      code,                    // Column L: private link code for the email
      data.email ? 'pending' : ''  // Column M: email status
    ]);

    // Update GuestList for this guest
    for (var j = 1; j < guestData.length; j++) {
      if (guestData[j][0] === g.guestId) {
        // Update displayName for plus-ones with the name entered in the form
        if (String(guestData[j][3]).toLowerCase() === 'plusone' && g.guestName) {
          guestSheet.getRange(j + 1, 3).setValue(g.guestName);
        }
        // Mark guest as responded (Column E = 5th column)
        guestSheet.getRange(j + 1, 5).setValue(true);
        break;
      }
    }
  }

  return anyoneComing;
}

/* ---------- Confirmation emails ---------- */

// Plain-language versions of the attendance choices
function attendingLabel(value) {
  if (value === 'wedding-and-rehearsal') return 'Wedding & rehearsal dinner';
  if (value === 'wedding-only') return 'Wedding only';
  if (value === 'yes') return 'Attending';
  return 'Can’t make it';
}

function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// The sentence about deadlines for guest emails (depends on today's date).
// anyoneComing: whether anyone on the RSVP is coming.
function changeDeadlineText(anyoneComing) {
  var now = new Date();
  if (!anyoneComing) {
    return now < ATTENDANCE_DEADLINE ? 'If your plans change, you can update your RSVP before May 24, 2027.' : '';
  }
  if (now < ATTENDANCE_DEADLINE) {
    return 'You can change who’s coming until May 24, 2027, and everything else until July 14, 2027.';
  }
  if (now < EDIT_DEADLINE) return 'You can update dinner choices and your other answers until July 14, 2027.';
  return '';
}

// Can this RSVP still be changed at all? (People who are coming can change
// dinner and answers until July 14; a "can't make it" RSVP until May 24.)
function rsvpStillEditable(anyoneComing) {
  var now = new Date();
  return anyoneComing ? now < EDIT_DEADLINE : now < ATTENDANCE_DEADLINE;
}

// One row per guest for the summary in guest emails:
// "Wedding & rehearsal dinner · Chicken · Dietary notes: ..."
function guestSummaryRows(guests, songRequest, specialSong) {
  var rows = [];
  guests.forEach(function (g) {
    var details = [attendingLabel(g.attending)];
    if (g.attending !== 'no' && g.mealChoice) details.push(g.mealChoice);
    if (g.attending !== 'no' && g.dietaryRestrictions) details.push('Dietary notes: ' + g.dietaryRestrictions);
    rows.push([g.guestName, details.join(' · ')]);
  });
  if (specialSong) rows.push(['Your special song', specialSong]);
  if (songRequest) rows.push(['Your song requests', songRequest]);
  return rows;
}

// Builds a guest email in the website's style. Returns { subject, text, html }.
//   e: { subject, hello, paragraphs: [...], rows: [[title, details]],
//        closing: [...], buttonText, link,
//        buttonNote (optional: small gray line under the button, followed
//                    by the link itself, for when the button won't open),
//        extra (optional: { html, text } for an extra section, like the
//               room block, shown after a divider line before "Love,"),
//        hero (optional: a photo's web address, shown above the greeting),
//        body (optional: { html, text } for custom sections after the
//              first paragraphs, like a schedule),
//        footnote (optional: a small gray line under the button),
//        footnoteLink (optional: makes the footnote a green link to this address) }
function buildGuestEmail(e) {
  var paragraphs = (e.paragraphs || []).filter(Boolean);
  var closing = (e.closing || []).filter(Boolean);
  var rows = e.rows || [];

  // Plain-text version (for email apps that don't show formatting)
  var text = e.hello + '\n\n' + paragraphs.join('\n\n') +
    (e.body ? '\n\n' + e.body.text : '') +
    rows.map(function (r) { return '\n  ' + r[0] + ': ' + r[1]; }).join('') +
    (closing.length ? '\n\n' + closing.join('\n\n') : '') +
    (e.buttonText ? '\n' + e.buttonText + ': ' + e.link : '') +
    (e.footnote ? '\n' + e.footnote + (e.footnoteLink ? ': ' + e.footnoteLink : '') : '') +
    (e.extra ? '\n\n' + e.extra.text : '') +
    '\n\nLove,\nJenna & Liam';

  // Sizes are set right on each table cell: some email apps (like Apple Mail)
  // don't pass the email's text size into tables, so they came out small
  var rowsHtml = rows.map(function (r) {
    return '<tr><td style="padding:10px 0;border-bottom:1px solid #e8e4df;font-size:16px;line-height:1.5;">' +
      '<strong style="color:#2c3e2d;font-size:16px;">' + escapeHtml(r[0]) + '</strong><br>' +
      '<span style="color:#6b6b6b;font-size:16px;">' + escapeHtml(r[1]) + '</span></td></tr>';
  }).join('');
  var button = e.buttonText ? emailButton(e.buttonText, e.link, '24px auto') : '';
  if (e.buttonNote) {
    button = emailButton(e.buttonText, e.link, '24px auto 12px') +
      '<p style="text-align:center;color:#8a8a8a;font-size:12px;line-height:18px;margin:0 0 20px;">' +
        escapeHtml(e.buttonNote) + '<br>' +
        '<a href="' + e.link + '" style="color:#8a8a8a;text-decoration:underline;word-break:break-all;">' +
          escapeHtml(e.link.replace(/^https:\/\//, '')) + '</a></p>';
  }
  if (e.footnote) {
    button = emailButton(e.buttonText, e.link, '24px auto 12px') +
      '<p style="text-align:center;color:#8a8a8a;font-size:13px;line-height:19px;margin:0 0 24px;">' +
        (e.footnoteLink ? '<a href="' + e.footnoteLink + '" style="color:#5c7a4e;text-decoration:underline;">' + escapeHtml(e.footnote) + '</a>'
                        : escapeHtml(e.footnote)) + '</p>';
  }
  var extra = e.extra ? '<div style="border-top:1px solid #e8e4df;margin:8px 0 24px;"></div>' + e.extra.html : '';
  var hero = e.hero ? '<img src="' + e.hero + '" width="520" alt="" style="display:block;width:100%;height:auto;border:0;border-radius:8px;margin:0 0 20px;">' : '';
  var html =
    '<div style="background:#ffffff;padding:24px 16px;font-family:Helvetica,Arial,sans-serif;color:#3a3a3a;font-size:15px;line-height:1.6;">' +
      '<div style="max-width:520px;margin:0 auto;">' +
        // The oak crest from the website, above our names
        '<p style="text-align:center;margin:0 0 12px;">' +
          '<img src="' + EMAIL_CREST_URL + '" width="160" alt="" style="width:160px;max-width:60%;height:auto;border:0;"></p>' +
        '<p style="font-family:Georgia,serif;font-size:22px;color:#2c3e2d;text-align:center;margin:0 0 4px;">Jenna &amp; Liam</p>' +
        '<p style="text-align:center;color:#6b6b6b;font-size:12px;letter-spacing:2px;text-transform:uppercase;margin:0 0 28px;">July 24, 2027 &middot; Monterey, California</p>' +
        hero +
        '<p>' + escapeHtml(e.hello) + '</p>' +
        paragraphs.map(function (p) { return '<p>' + escapeHtml(p) + '</p>'; }).join('') +
        (e.body ? e.body.html : '') +
        (rowsHtml ? '<table style="width:100%;border-collapse:collapse;margin:8px 0 20px;">' + rowsHtml + '</table>' : '') +
        closing.map(function (p) { return '<p>' + escapeHtml(p) + '</p>'; }).join('') +
        button +
        extra +
        '<p>Love,<br>Jenna &amp; Liam</p>' +
      '</div>' +
    '</div>';

  return { subject: e.subject, text: text, html: html };
}

// The confirmation email for a new RSVP.
//   info: { firstName, guests: [{ guestName, attending, mealChoice,
//           dietaryRestrictions }], songRequest, specialSong,
//           finishedExtras, answeredOptional, link }
// The optional questions are only mentioned if they haven't answered any
// of them (and didn't go through them on the page).
function composeEmail(info) {
  var coming = info.guests.some(function (g) { return g.attending && g.attending !== 'no'; });
  var hello = info.firstName ? 'Hi ' + info.firstName + ',' : 'Hi there,';
  var deadline = changeDeadlineText(coming);
  var editable = rsvpStillEditable(coming);

  if (coming) {
    var answered = info.finishedExtras || info.answeredOptional;
    var closing;
    if (answered) {
      closing = deadline ? 'Need to change anything? ' + deadline : 'Need to change anything? Just reply to this email.';
    } else {
      closing = 'Want to answer our optional questions about music, photos, and where you’re traveling from? ' +
        'You can do that from your RSVP page' + (deadline ? ', and make changes there too. ' + deadline : '.');
    }
    return buildGuestEmail({
      subject: 'Your RSVP to Jenna and Liam’s wedding',
      hello: hello,
      paragraphs: ['Thanks for RSVPing! Here’s what we have for you:'],
      rows: guestSummaryRows(info.guests, info.songRequest, info.specialSong),
      closing: [closing],
      buttonText: 'View your RSVP',
      link: info.link,
      extra: new Date() < ROOM_BLOCK_CUTOFF ?
        roomBlockSection('Looking for a place to stay? We have a room block at the Portola Hotel & Spa in downtown Monterey, right by Fisherman’s Wharf.') : null
    });
  }
  return buildGuestEmail({
    subject: 'Your RSVP to Jenna and Liam’s wedding',
    hello: hello,
    paragraphs: ['Thanks for letting us know you can’t make it. We’ll miss you, and we’re grateful for your love and friendship!'],
    closing: [deadline],
    buttonText: editable ? 'Update your RSVP' : '',
    link: info.link
  });
}

// The email after a guest changes their RSVP on their Your RSVP page
//   info: { firstName, guests, songRequest, specialSong, link }
function composeUpdateEmail(info) {
  var coming = info.guests.some(function (g) { return g.attending && g.attending !== 'no'; });
  var hello = info.firstName ? 'Hi ' + info.firstName + ',' : 'Hi there,';
  var editable = rsvpStillEditable(coming);
  if (coming) {
    return buildGuestEmail({
      subject: 'Your updated RSVP to Jenna and Liam’s wedding',
      hello: hello,
      paragraphs: ['Your changes are saved. Here’s your updated RSVP:'],
      rows: guestSummaryRows(info.guests, info.songRequest, info.specialSong),
      closing: [changeDeadlineText(true)],
      buttonText: 'View your RSVP',
      link: info.link
    });
  }
  return buildGuestEmail({
    subject: 'Your updated RSVP to Jenna and Liam’s wedding',
    hello: hello,
    paragraphs: ['Thanks for letting us know you can’t make it anymore. We’ll miss you, and we’re grateful for your love and friendship!'],
    closing: [new Date() < ATTENDANCE_DEADLINE ? 'If your plans change again, you can update your RSVP until May 24, 2027.' : ''],
    buttonText: editable ? 'Update your RSVP' : '',
    link: info.link
  });
}

// The email with a private link, for guests who already RSVPed and asked for
// it on the RSVP page. No RSVP details, since whoever asked may not be the
// person who RSVPed.
function composeLinkEmail(info) {
  return buildGuestEmail({
    subject: 'View or update your RSVP',
    hello: info.firstName ? 'Hi ' + info.firstName + ',' : 'Hi there,',
    paragraphs: ['Here’s your private link to see your RSVP to our wedding and make changes.'],
    closing: [changeDeadlineText(info.anyoneComing)],
    buttonText: 'View your RSVP',
    link: info.link
  });
}

/* ---------- Emails to Jenna & Liam ---------- */

// How many guests are coming, can't make it, or haven't RSVPed yet (each
// guest's latest answer counts)
function rsvpCounts() {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var guests = ss.getSheetByName(GUEST_SHEET).getDataRange().getValues();
  var responses = ss.getSheetByName(RESPONSE_SHEET).getDataRange().getValues();
  var latest = {};
  for (var i = 1; i < responses.length; i++) latest[responses[i][2]] = String(responses[i][4] || '');
  var counts = { coming: 0, cant: 0, waiting: 0 };
  for (var j = 1; j < guests.length; j++) {
    if (!guests[j][0]) continue;
    var a = latest[guests[j][0]];
    if (a === undefined || a === '') counts.waiting++;
    else if (a === 'no') counts.cant++;
    else counts.coming++;
  }
  return counts;
}

// Builds an email to Jenna & Liam. Returns { subject, text, html }.
//   e: { subject, heading, counts (optional): { coming, cant, waiting,
//        change: { coming, cant } }, intro, rows: [[title, details]], closing }
function buildCoupleEmail(e) {
  var c = e.counts;
  function tag(n) {
    if (!n) return '';
    return ' <span style="display:inline-block;background:#ffffff;color:#5c7a4e;font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:16px;font-weight:bold;padding:2px 7px;border-radius:10px;vertical-align:middle;">' +
      (n > 0 ? '+' + n : '−' + Math.abs(n)) + '</span>';
  }
  // Each box is a fixed-height table cell with its contents centered
  // top-to-bottom (the dependable way to center things in email apps). The
  // numbers use same-height digits: Georgia's default digits dip below the
  // line, which made the numbers look like they sat low.
  function box(num, label, bg, border, change) {
    return '<td width="33%" style="padding:0 5px;">' +
      '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-collapse:separate;"><tr>' +
        '<td align="center" valign="middle" height="80" style="height:80px;background:' + bg + ';' +
          (border ? 'border:1px solid #e8e4df;' : '') + 'border-radius:8px;padding:0 6px;text-align:center;vertical-align:middle;">' +
          '<div style="font-family:Georgia,serif;font-size:30px;line-height:34px;color:#2c3e2d;font-variant-numeric:lining-nums;font-feature-settings:\'lnum\' 1;">' +
            num + tag(change) + '</div>' +
          '<div style="font-size:11px;line-height:14px;margin-top:4px;letter-spacing:1.5px;color:#6b6b6b;font-weight:bold;">' + label + '</div>' +
        '</td></tr></table></td>';
  }
  var countsHtml = c
    ? '<table style="width:100%;border-collapse:collapse;margin:4px -5px 18px;"><tr>' +
        box(c.coming, 'COMING', '#e8efe5', false, c.change && c.change.coming) +
        box(c.cant, 'CAN’T MAKE IT', '#f4f2ee', false, c.change && c.change.cant) +
        box(c.waiting, 'NO RSVP YET', '#ffffff', true, 0) +
      '</tr></table>'
    : '';
  var rowsHtml = (e.rows || []).map(function (r) {
    return '<tr><td style="padding:10px 0;border-bottom:1px solid #e8e4df;font-size:16px;line-height:1.5;">' +
      '<strong style="color:#2c3e2d;font-size:16px;">' + escapeHtml(r[0]) + '</strong><br>' +
      '<span style="color:#6b6b6b;font-size:16px;">' + escapeHtml(r[1]) + '</span></td></tr>';
  }).join('');
  var html =
    '<div style="background:#ffffff;padding:24px 16px;font-family:Helvetica,Arial,sans-serif;color:#3a3a3a;font-size:15px;line-height:1.6;">' +
      '<div style="max-width:520px;margin:0 auto;">' +
        '<p style="font-size:11px;letter-spacing:2px;color:#7a9a6d;font-weight:bold;margin:0 0 6px;">WEDDING WEBSITE</p>' +
        '<p style="font-family:Georgia,serif;font-size:22px;color:#2c3e2d;margin:0 0 14px;">' + escapeHtml(e.heading) + '</p>' +
        countsHtml +
        '<p>' + escapeHtml(e.intro) + '</p>' +
        (rowsHtml ? '<table style="width:100%;border-collapse:collapse;margin:8px 0 20px;">' + rowsHtml + '</table>' : '') +
        (e.closing ? '<p>' + escapeHtml(e.closing) + '</p>' : '') +
        emailButton('Open RSVP sheet', responsesTabUrl(), '24px auto 8px') +
      '</div>' +
    '</div>';
  var text = e.heading + '\n\n' +
    (c ? 'Coming: ' + c.coming + ' · Can’t make it: ' + c.cant + ' · No RSVP yet: ' + c.waiting + '\n\n' : '') +
    e.intro + (e.rows || []).map(function (r) { return '\n  ' + r[0] + ': ' + r[1]; }).join('') +
    (e.closing ? '\n\n' + e.closing : '') + '\n\nRSVP sheet: ' + responsesTabUrl();
  return { subject: e.subject, text: text, html: html };
}

// A link straight to the Responses tab of the RSVP sheet
function responsesTabUrl() {
  try {
    var tab = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(RESPONSE_SHEET);
    return SHEET_URL + '#gid=' + tab.getSheetId();
  } catch (e) {
    return SHEET_URL;
  }
}

// Sends an email to Jenna & Liam (if their addresses are set up)
function notifyCouple(email) {
  var to = PropertiesService.getScriptProperties().getProperty('NOTIFY_EMAILS');
  if (!to) {
    console.log('NOTIFY_EMAILS isn’t set in Script properties, so no notification was sent.');
    return;
  }
  sendOrQueue(to, email);
}

function nowLabel() {
  return Utilities.formatDate(new Date(), 'America/Los_Angeles', "MMM d 'at' h:mm a");
}

// "Morgan Lee" or "Morgan Lee's party"
function partyLabel(name, size) {
  return size > 1 ? name + '’s party' : name;
}

// After a new RSVP is saved
function notifyNewRsvp(data) {
  var guests = data.guests || [];
  var submitter = guests.filter(function (g) { return g.guestId === data.submittedBy; })[0] || guests[0];
  var name = submitter ? submitter.guestName : 'Someone';
  var coming = guests.filter(function (g) { return g.attending && g.attending !== 'no'; }).length;
  var cant = guests.length - coming;
  var counts = rsvpCounts();
  counts.change = { coming: coming, cant: cant };

  var subject = coming === 0
    ? 'New RSVP: ' + partyLabel(name, guests.length) + ' can’t make it'
    : 'New RSVP: ' + partyLabel(name, guests.length) + ' (' + coming + ' coming' + (cant ? ', ' + cant + ' can’t' : '') + ')';
  var rows = guests.map(function (g) {
    var details = [attendingLabel(g.attending)];
    if (g.attending !== 'no' && g.mealChoice) details.push(g.mealChoice);
    if (g.attending !== 'no' && g.dietaryRestrictions) details.push('Dietary notes: ' + g.dietaryRestrictions);
    return [g.guestName, details.join(' · ')];
  });
  notifyCouple(buildCoupleEmail({
    subject: subject,
    heading: 'New RSVP',
    counts: counts,
    intro: name + ' just RSVPed' + (guests.length > 1 ? ' for their party' : '') + '.',
    rows: rows
  }));
}

// A "bulletproof" email button: the color is on a small table cell, and the
// link fills the whole cell. That way a tap anywhere on the button opens the
// link in every email app (some, like iPhone Mail, can ignore taps on a link
// that's only styled to look like a button).
// outline: true makes a white button with a dark green border, for a
// second, less important button.
function emailButton(text, link, margin, outline) {
  var bg = outline ? '#ffffff' : '#2c3e2d';
  var color = outline ? '#2c3e2d' : '#ffffff';
  return '<table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center" style="margin:' + margin + ';border-collapse:separate;">' +
    '<tr><td align="center" bgcolor="' + bg + '" style="background:' + bg + ';border-radius:6px;' + (outline ? 'border:1px solid #2c3e2d;' : '') + '">' +
      '<a href="' + link + '" target="_blank" style="display:block;padding:12px 24px;font-family:Helvetica,Arial,sans-serif;' +
        'font-size:13px;line-height:18px;letter-spacing:1px;text-transform:uppercase;color:' + color + ';text-decoration:none;border-radius:6px;">' +
        escapeHtml(text) + '</a>' +
    '</td></tr></table>';
}

/* ---------- Email outbox: nothing gets lost if Gmail says "not right now" ---------- */
// Gmail lets a script email about 100 people a day, counted over the last 24
// hours. If an email can't go out, it waits in a hidden "Email outbox" tab in
// the RSVP spreadsheet instead of being dropped. The 10-minute timer
// (sendPendingEmails) sends waiting emails, oldest first, as soon as Gmail
// allows. (RSVP confirmations don't need this: they're rebuilt from the
// Responses tab and the timer retries them on its own.)
var OUTBOX_SHEET = 'Email outbox';

// Sends an email now, or saves it to the outbox if Gmail won't send it yet
function sendOrQueue(to, email) {
  try {
    sendComposedEmail(to, email);
    return true;
  } catch (err) {
    console.error('Email to ' + to + ' is waiting in the outbox: ' + err);
    var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
    var sheet = ss.getSheetByName(OUTBOX_SHEET);
    if (!sheet) {
      sheet = ss.insertSheet(OUTBOX_SHEET);
      sheet.appendRow(['Waiting since', 'To', 'Subject', 'Plain text', 'HTML', 'Tries', 'Last error']);
      sheet.hideSheet();
    }
    sheet.appendRow([new Date(), to, email.subject, email.text, email.html, 1, String(err)]);
    return false;
  }
}

// Sends what's waiting in the outbox, oldest first. Stops at the first email
// Gmail refuses (it's still at its limit). Returns true if the outbox is empty.
function sendOutbox() {
  var sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(OUTBOX_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return true;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return false;  // another check is already sending
  try {
    var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, 7).getValues();
    var sent = 0;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      try {
        sendComposedEmail(r[1], { subject: r[2], text: r[3], html: r[4] });
        sent++;
      } catch (err) {
        sheet.getRange(i + 2, 6, 1, 2).setValues([[Number(r[5]) + 1, String(err)]]);
        break;
      }
    }
    if (sent) sheet.deleteRows(2, sent);  // the ones that went out (always the oldest)
    return sent === rows.length;
  } finally {
    lock.releaseLock();
  }
}

function sendComposedEmail(to, email) {
  GmailApp.sendEmail(to, email.subject, email.text, {
    htmlBody: email.html,
    from: EMAIL_FROM,
    name: EMAIL_NAME,
    replyTo: EMAIL_FROM
  });
}

// Sends the email for one RSVP (found by its code), using what's saved in
// the Responses tab. Only ever sends once per RSVP: rows are marked "sent".
function sendConfirmationForCode(code, finishedExtras) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);  // so the page and the timer can't both send it
  try {
    var sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(RESPONSE_SHEET);
    var rows = sheet.getDataRange().getValues();
    var rowNumbers = [], guests = [], info = { songRequest: '', specialSong: '', email: '', submittedBy: '', photos: '' };

    for (var i = 1; i < rows.length; i++) {
      var r = rows[i];
      if (r[CODE_COLUMN - 1] !== code) continue;
      if (r[STATUS_COLUMN - 1] !== 'pending') return;  // already sent (or no email)
      rowNumbers.push(i + 1);
      guests.push({ guestId: r[2], guestName: r[3], attending: r[4], mealChoice: r[5], dietaryRestrictions: r[6] });
      info.songRequest = info.songRequest || r[7];
      info.submittedBy = r[8];
      info.specialSong = info.specialSong || r[9];
      info.email = r[10];
      info.photos = info.photos || r[PHOTOS_COLUMN - 1];
    }
    if (!rowNumbers.length || !info.email) return;

    var firstName = '';
    guests.forEach(function (g) {
      if (g.guestId === info.submittedBy) firstName = String(g.guestName).split(' ')[0];
    });

    sendComposedEmail(info.email, composeEmail({
      firstName: firstName,
      guests: guests,
      songRequest: info.songRequest,
      specialSong: info.specialSong,
      finishedExtras: finishedExtras,
      // Answered any optional question? Then the email won't ask them to
      answeredOptional: !!(info.songRequest || info.specialSong || info.photos || pinForCode(code)),
      link: RSVP_PAGE_URL + '?code=' + code
    }));

    rowNumbers.forEach(function (n) { sheet.getRange(n, STATUS_COLUMN).setValue('sent'); });
  } finally {
    lock.releaseLock();
  }
}

// POST from the page: the guest finished the optional questions (or chose
// "Maybe later"). Saves any last song answers, then sends their email.
//   data: { code, finishedExtras, songRequest, specialSong, partyId, guestIds }
function sendConfirmation(data) {
  if (data.songRequest || data.specialSong) {
    submitExtras(data);
    SpreadsheetApp.flush();  // make sure the email sees the saved answers
  }
  try {
    sendConfirmationForCode(data.code, !!data.finishedExtras);
  } catch (err) {
    console.error('RSVP email failed: ' + err);
  }
  return jsonResponse({ success: true });
}

// Runs automatically every 10 minutes (set up by setUpEmails). Sends any
// email that's been waiting longer than PENDING_EMAIL_MINUTES, for guests
// who left the page without finishing or skipping the optional questions.
function sendPendingEmails() {
  try {
    guestIndex(true);  // keep the guest list ready, so searches on the RSVP page are quick
  } catch (err) {
    console.error('Guest list refresh failed: ' + err);
  }
  if (!sendOutbox()) return;  // Gmail is still at its limit, so try again next time
  sendCountdownEmails();      // the scheduled emails before the wedding (only on their dates)
  var rows = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(RESPONSE_SHEET).getDataRange().getValues();
  var cutoff = new Date().getTime() - PENDING_EMAIL_MINUTES * 60 * 1000;
  var done = {};
  for (var i = 1; i < rows.length; i++) {
    var code = rows[i][CODE_COLUMN - 1];
    if (!code || done[code] || rows[i][STATUS_COLUMN - 1] !== 'pending') continue;
    if (new Date(rows[i][0]).getTime() > cutoff) continue;  // give them time to finish
    done[code] = true;
    try {
      sendConfirmationForCode(code, false);
    } catch (err) {
      console.error('Pending RSVP email failed: ' + err);
      return;  // most likely Gmail's daily limit, so stop until the next check
    }
  }
}

// RUN THIS ONCE from the Apps Script editor (choose it in the function menu
// at the top, then click Run). It:
//   1. asks for permission to send email and run on a timer,
//   2. starts the 10-minute timer for waiting emails, and
//   3. sends you a sample of every email, to check the wording and design.
function setUpEmails() {
  var hasTimer = ScriptApp.getProjectTriggers().some(function (t) {
    return t.getHandlerFunction() === 'sendPendingEmails';
  });
  if (!hasTimer) {
    ScriptApp.newTrigger('sendPendingEmails').timeBased().everyMinutes(10).create();
  }
  sendSampleEmails();
}

// Sends you (whoever runs it) a sample of every email
function sendSampleEmails() {
  var me = Session.getActiveUser().getEmail();
  var guests = [
    { guestId: 'S1', guestName: 'Sample Guest', attending: 'wedding-and-rehearsal', mealChoice: 'Salmon', dietaryRestrictions: '' },
    { guestId: 'S2', guestName: 'Sample Plusone', attending: 'yes', mealChoice: 'Chicken', dietaryRestrictions: 'No nuts' }
  ];
  var declined = [{ guestId: 'S1', guestName: 'Sample Guest', attending: 'no' }];
  var link = RSVP_PAGE_URL + '?code=sample';
  sendComposedEmail(me, composeEmail({ firstName: 'Sample', guests: guests, link: link }));
  sendComposedEmail(me, composeEmail({ firstName: 'Sample', guests: guests, songRequest: 'September by Earth, Wind & Fire',
    specialSong: 'At Last by Etta James', answeredOptional: true, link: link }));
  sendComposedEmail(me, composeEmail({ firstName: 'Sample', guests: declined, link: link }));
  sendComposedEmail(me, composeUpdateEmail({ firstName: 'Sample', guests: guests, link: link }));
  sendComposedEmail(me, composeUpdateEmail({ firstName: 'Sample', guests: declined, link: link }));
  sendComposedEmail(me, composeLinkEmail({ firstName: 'Sample', anyoneComing: true, link: link }));
  var counts = rsvpCounts();
  counts.change = { coming: 2, cant: 0 };
  var sample = buildCoupleEmail({ subject: '(Sample) New RSVP: Sample Guest’s party (2 coming)', heading: 'New RSVP', counts: counts,
    intro: 'Sample Guest just RSVPed for their party.',
    rows: guestSummaryRows(guests) });
  sendComposedEmail(me, sample);
  sendComposedEmail(me, buildCoupleEmail({ subject: '(Sample) RSVP change: Sample Guest’s party', heading: 'RSVP change',
    intro: 'Sample Guest updated their party’s RSVP on ' + nowLabel() + '. Here’s what changed:',
    rows: [['Sample Plusone', 'Dinner: Chicken → Salmon']],
    closing: 'Everything else stayed the same. Their full RSVP is in the Responses tab.' }));
}

/* ---------- One-time email: letting earlier guests know they can update their RSVP ---------- */
// Sent once to everyone who RSVPed before the Your RSVP page existed, so they
// know they can check and change their RSVP. One email per RSVP, to the
// address on it. RSVPs from before private links existed get a link code
// first (Responses column L). To use it, in the Apps Script editor pick one of these in
// the function menu at the top, then click Run:
//   1. announceDryRun:  lists who would get it (see the Execution log at the
//                       bottom). Sends nothing.
//   2. announcePreview: sends YOU one sample of each version (using real
//                       RSVPs). Sends nothing to guests.
//   3. announceSendAll: sends it to everyone on the list. Each RSVP is marked
//                       in the "announced" column (Responses column O), so
//                       running it again never emails anyone twice. If Gmail's
//                       daily limit stops it partway, run it again tomorrow.
var ANNOUNCED_COLUMN = 15;  // Responses column O
// Only RSVPs from before the new emails started (October 11, 2026, Pacific
// time). Anyone who RSVPs after that already got a link in their confirmation.
var ANNOUNCE_BEFORE = new Date('2026-10-11T07:00:00Z');

// Older RSVPs (from before private links existed) have no code. Their rows
// were saved together, so they share a time, party, and submitter.
function rsvpGroupKey(r) {
  return 'old:' + new Date(r[0]).getTime() + '|' + r[1] + '|' + r[8];
}

// Gives every older RSVP its own private link code (Responses column L).
// Returns how many RSVPs got one. (Leaves the email status column alone, so
// no old confirmation emails are sent.)
function addMissingCodes() {
  var sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(RESPONSE_SHEET);
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var values = sheet.getDataRange().getValues();
    var codes = {}, added = 0;
    for (var i = 1; i < values.length; i++) {
      var r = values[i];
      if (!r[2] || r[CODE_COLUMN - 1]) continue;
      var key = rsvpGroupKey(r);
      if (!codes[key]) {
        codes[key] = Utilities.getUuid().replace(/-/g, '');
        added++;
      }
      sheet.getRange(i + 1, CODE_COLUMN).setValue(codes[key]);
    }
    SpreadsheetApp.flush();
    return added;
  } finally {
    lock.releaseLock();
  }
}

// Everyone who should get the one-time email (and hasn't yet)
function announcementTargets() {
  var values = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(RESPONSE_SHEET).getDataRange().getValues();
  var byCode = {}, order = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    if (!r[2]) continue;
    var code = r[CODE_COLUMN - 1] || rsvpGroupKey(r);  // (older RSVP: no code yet)
    if (!byCode[code]) {
      byCode[code] = { code: code, partyId: r[1], submittedBy: r[8], email: String(r[10] || '').trim(), when: new Date(r[0]),
        guests: [], rows: [], songRequest: '', specialSong: '', photos: '', announced: false };
      order.push(code);
    }
    var t = byCode[code];
    t.rows.push(i + 1);
    t.guests.push({ guestId: r[2], guestName: r[3], attending: r[4], mealChoice: r[5], dietaryRestrictions: r[6] });
    t.songRequest = t.songRequest || r[7];
    t.specialSong = t.specialSong || r[9];
    t.photos = t.photos || r[PHOTOS_COLUMN - 1];
    if (r[ANNOUNCED_COLUMN - 1]) t.announced = true;
  }
  // If the same person RSVPed for the same party more than once, only their
  // latest RSVP gets the email
  var latest = {};
  order.forEach(function (code) {
    var t = byCode[code];
    if (t.email) latest[t.email.toLowerCase() + '|' + t.partyId] = code;
  });
  return order.map(function (code) { return byCode[code]; }).filter(function (t) {
    return t.email && !t.announced && t.when < ANNOUNCE_BEFORE &&
      latest[t.email.toLowerCase() + '|' + t.partyId] === t.code;
  });
}

function composeAnnouncement(t) {
  var coming = t.guests.some(function (g) { return g.attending && g.attending !== 'no'; });
  var submitter = t.guests.filter(function (g) { return g.guestId === t.submittedBy; })[0] || t.guests[0];
  var hello = submitter ? 'Hi ' + String(submitter.guestName).split(' ')[0] + ',' : 'Hi there,';
  var link = RSVP_PAGE_URL + '?code=' + t.code;
  if (coming) {
    var answered = !!(t.songRequest || t.specialSong || t.photos || pinForCode(t.code));
    return buildGuestEmail({
      subject: 'Your RSVP to Jenna and Liam’s wedding',
      hello: hello,
      paragraphs: ['Thanks again for RSVPing to our wedding! We just added a way to see your RSVP and make changes yourself on our website. Here’s what we have for you:'],
      rows: guestSummaryRows(t.guests, t.songRequest, t.specialSong),
      closing: ['If you want to change anything, you can do it from your RSVP page.' +
        (answered ? '' : ' You can also answer our optional questions about music, photos, and where you’re traveling from.') +
        ' ' + changeDeadlineText(true)],
      buttonText: 'View your RSVP',
      link: link
    });
  }
  return buildGuestEmail({
    subject: 'Your RSVP to Jenna and Liam’s wedding',
    hello: hello,
    paragraphs: ['Thanks again for letting us know you can’t make it to our wedding. We’ll find another time to see each other!'],
    closing: ['We just added a way to see your RSVP and update it yourself on our website. If your plans change, you can update your RSVP anytime before May 24, 2027.'],
    buttonText: 'Update your RSVP',
    link: link
  });
}

// 1. Lists who would get it. Changes nothing and sends nothing.
function announceDryRun() {
  var targets = announcementTargets();
  var needCodes = targets.filter(function (t) { return t.code.indexOf('old:') === 0; }).length;
  targets.forEach(function (t) {
    var coming = t.guests.some(function (g) { return g.attending && g.attending !== 'no'; });
    console.log((coming ? 'Coming        ' : 'Can’t make it ') + t.email + '  (' +
      t.guests.map(function (g) { return g.guestName; }).join(', ') + ')');
  });
  console.log(targets.length + ' emails would be sent. ' + needCodes +
    ' of these are older RSVPs that will get a private link code first. (Nothing was changed or sent.)');
  // RSVPs with no email address can't get it
  var values = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(RESPONSE_SHEET).getDataRange().getValues();
  var noEmail = {};
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    if (r[2] && !String(r[10] || '').trim()) {
      var k = r[CODE_COLUMN - 1] || rsvpGroupKey(r);
      (noEmail[k] = noEmail[k] || []).push(r[3]);
    }
  }
  Object.keys(noEmail).forEach(function (k) { console.log('No email address, so skipped: ' + noEmail[k].join(', ')); });
}

// 2. Sends you one sample of each version, using real RSVPs. Sends nothing to guests.
function announcePreview() {
  var me = Session.getActiveUser().getEmail();
  addMissingCodes();  // the preview's button needs a real link
  var targets = announcementTargets();
  var coming = targets.filter(function (t) { return t.guests.some(function (g) { return g.attending && g.attending !== 'no'; }); })[0];
  var cant = targets.filter(function (t) { return !t.guests.some(function (g) { return g.attending && g.attending !== 'no'; }); })[0];
  [coming, cant].forEach(function (t) {
    if (!t) return;
    var email = composeAnnouncement(t);
    email.subject = '(Preview for ' + t.email + ') ' + email.subject;
    sendComposedEmail(me, email);
  });
  console.log('Sent you ' + [coming, cant].filter(Boolean).length + ' preview(s). Nothing was sent to guests.');
}

// 3. Sends it to everyone on the list, marking each RSVP as it goes
function announceSendAll() {
  var sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(RESPONSE_SHEET);
  if (!sheet.getRange(1, ANNOUNCED_COLUMN).getValue()) sheet.getRange(1, ANNOUNCED_COLUMN).setValue('announced');
  addMissingCodes();
  var targets = announcementTargets();
  var sent = 0;
  for (var i = 0; i < targets.length; i++) {
    var t = targets[i];
    try {
      sendComposedEmail(t.email, composeAnnouncement(t));
    } catch (err) {
      console.log('Stopped after ' + sent + ' emails: ' + err + '. Run announceSendAll again tomorrow to send the rest (no one gets it twice).');
      return;
    }
    t.rows.forEach(function (row) { sheet.getRange(row, ANNOUNCED_COLUMN).setValue(new Date()); });
    SpreadsheetApp.flush();
    sent++;
  }
  console.log('Sent ' + sent + ' emails. Everyone on the list has it now.');
}

/* ---------- One-time follow-up: "A working link to your RSVP" ---------- */
// The one-time email's button didn't open in some phone email apps, so this
// sends everyone who got it a working link. Guests who are coming also hear
// about the Portola room block. Run from the Apps Script editor, same as the
// one-time email:
//   1. followUpDryRun:  lists who would get it. Sends nothing.
//   2. followUpPreview: sends YOU one sample of each version (using real
//                       RSVPs). Sends nothing to guests.
//   3. followUpSendAll: sends it to everyone on the list. Each RSVP is marked
//                       in the "followed up" column (Responses column P), so
//                       running it again never emails anyone twice.
var FOLLOWUP_COLUMN = 16;  // Responses column P
var ROOM_BLOCK_URL = 'https://book.passkey.com/go/ParrishGardenWedding2027';
var ROOM_BLOCK_PHOTOS = [
  { src: 'https://jennaliam.info/images/portola/courtyard.jpg', alt: 'The Portola courtyard at night' },
  { src: 'https://jennaliam.info/images/portola/room.jpg', alt: 'A Portola guest room' },
  { src: 'https://jennaliam.info/images/portola/harbor.jpg', alt: 'Monterey harbor at sunset' }
];

// Everyone who got the one-time email and hasn't gotten this one yet
function followUpTargets() {
  var values = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(RESPONSE_SHEET).getDataRange().getValues();
  var byCode = {}, order = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    var code = r[CODE_COLUMN - 1];
    if (!r[2] || !code) continue;
    if (!byCode[code]) {
      byCode[code] = { code: code, submittedBy: r[8], email: String(r[10] || '').trim(),
        guests: [], rows: [], announced: false, followedUp: false };
      order.push(code);
    }
    var t = byCode[code];
    t.rows.push(i + 1);
    t.guests.push({ guestId: r[2], guestName: r[3], attending: r[4] });
    if (r[ANNOUNCED_COLUMN - 1]) t.announced = true;
    if (r[FOLLOWUP_COLUMN - 1]) t.followedUp = true;
  }
  return order.map(function (code) { return byCode[code]; }).filter(function (t) {
    return t.email && t.announced && !t.followedUp;
  });
}

function isComing(t) {
  return t.guests.some(function (g) { return g.attending && g.attending !== 'no'; });
}

// After this, the room block is over, so emails stop mentioning it
var ROOM_BLOCK_CUTOFF = new Date('2027-06-24T07:00:00Z');  // midnight after June 23, Pacific

// The room block section: an intro line, three photos, the details, and a
// booking button. Shown in yes RSVP confirmations until the cutoff.
//   intro: the first line (it reads differently depending on the email)
function roomBlockSection(intro) {
  var details = 'The group rate is $309 a night (plus tax) for Friday, July 23 and Saturday, July 24. ' +
    'Rooms are limited, so book by June 23, 2027.';
  var note = 'Already booked at the Portola? Cancel and rebook through our link to get the group rate.';
  var photos = ROOM_BLOCK_PHOTOS.map(function (p, i) {
    return '<td width="33%" style="padding:0 ' + (i < 2 ? '4px' : '0') + ' 0 ' + (i > 0 ? '4px' : '0') + ';">' +
      '<img src="' + p.src + '" alt="' + escapeHtml(p.alt) + '" width="168" ' +
        'style="display:block;width:100%;height:auto;border:0;border-radius:6px;"></td>';
  }).join('');
  var html =
    '<p>' + escapeHtml(intro) + '</p>' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 16px;"><tr>' + photos + '</tr></table>' +
    '<p style="margin:0 0 8px;">' + escapeHtml(details) + '</p>' +
    '<p style="color:#6b6b6b;font-size:13px;line-height:1.5;margin:0;">' + escapeHtml(note) + '</p>' +
    emailButton('Book at group rate', ROOM_BLOCK_URL, '20px auto 10px', true) +
    '<p style="text-align:center;color:#6b6b6b;font-size:13px;margin:0 0 24px;">More on hotels and getting around: ' +
      '<a href="https://jennaliam.info/travel" style="color:#5c7a4e;text-decoration:underline;">jennaliam.info/travel</a></p>';
  var text = intro + '\n' + details + '\n' + note + '\nBook at group rate: ' + ROOM_BLOCK_URL +
    '\nMore on hotels and getting around: https://jennaliam.info/travel';
  return { html: html, text: text };
}

function composeFollowUp(t) {
  var coming = isComing(t);
  var submitter = t.guests.filter(function (g) { return g.guestId === t.submittedBy; })[0] || t.guests[0];
  var hello = submitter ? 'Hi ' + String(submitter.guestName).split(' ')[0] + ',' : 'Hi there,';
  return buildGuestEmail({
    subject: coming ? 'Your RSVP link, plus a hotel room block' : 'A working link to your RSVP',
    hello: hello,
    paragraphs: ['A quick follow-up to our last email: we noticed that on some mobile email apps, tapping the button didn’t open anything. Sorry about that! This one should work.'],
    buttonText: coming ? 'View your RSVP' : 'Update your RSVP',
    link: RSVP_PAGE_URL + '?code=' + t.code,
    buttonNote: 'If the button still doesn’t open, copy this link into your browser:',
    extra: coming ? roomBlockSection('Also, some good news: we now have a room block at the Portola Hotel & Spa in downtown Monterey, right by Fisherman’s Wharf.') : null
  });
}

// 1. Lists who would get it. Sends nothing.
function followUpDryRun() {
  var targets = followUpTargets();
  targets.forEach(function (t) {
    console.log((isComing(t) ? 'Coming        ' : 'Can’t make it ') + t.email + '  (' +
      t.guests.map(function (g) { return g.guestName; }).join(', ') + ')');
  });
  console.log(targets.length + ' emails would be sent. (Nothing was sent.)');
}

// 2. Sends you one sample of each version, using real RSVPs. Sends nothing to guests.
function followUpPreview() {
  var me = Session.getActiveUser().getEmail();
  var targets = followUpTargets();
  var coming = targets.filter(isComing)[0];
  var cant = targets.filter(function (t) { return !isComing(t); })[0];
  [coming, cant].forEach(function (t) {
    if (!t) return;
    var email = composeFollowUp(t);
    email.subject = '(Preview for ' + t.email + ') ' + email.subject;
    sendComposedEmail(me, email);
  });
  console.log('Sent you ' + [coming, cant].filter(Boolean).length + ' preview(s). Nothing was sent to guests.');
}

// 3. Sends it to everyone on the list, marking each RSVP as it goes
function followUpSendAll() {
  var sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(RESPONSE_SHEET);
  if (!sheet.getRange(1, FOLLOWUP_COLUMN).getValue()) sheet.getRange(1, FOLLOWUP_COLUMN).setValue('followed up');
  var targets = followUpTargets();
  var sent = 0;
  for (var i = 0; i < targets.length; i++) {
    var t = targets[i];
    try {
      sendComposedEmail(t.email, composeFollowUp(t));
    } catch (err) {
      console.log('Stopped after ' + sent + ' emails: ' + err + '. Run followUpSendAll again tomorrow to send the rest (no one gets it twice).');
      return;
    }
    t.rows.forEach(function (row) { sheet.getRange(row, FOLLOWUP_COLUMN).setValue(new Date()); });
    SpreadsheetApp.flush();
    sent++;
  }
  console.log('Sent ' + sent + ' emails. Everyone on the list has it now.');
}

/* ---------- Countdown emails: sent automatically before the wedding ---------- */
// Three emails to every RSVP with someone coming, each sent once on its date:
//   May 15, 2027:  "Traveling to Monterey" (schedule + travel tips; anyone who
//                  RSVPs yes after that gets it within 10 minutes)
//   July 7, 2027:  "Last chance to update your RSVP" (until changes lock July 14)
//   July 19, 2027: "See you this weekend!" (schedule, weather, shuttles, packing)
// The 10-minute timer (sendPendingEmails) checks the date and sends them, so
// there's nothing to turn on. Each RSVP gets marked in its own column of the
// Responses tab (Q, R, S), so no one gets an email twice. If Gmail's daily
// limit is reached, the rest wait in the Email outbox and go out after.
//
// BEFORE MAY 15, 2027, fill in these (they show up in the emails):
var CEREMONY_TIME = 'Time TBD';            // for example: '4:00 PM'
var SHUTTLE_PICKUP = '[Pickup spot]';      // for example: 'Portola Hotel & Spa'
var SHUTTLE_PICKUP_ADDRESS = '';           // for the map link, for example: 'Two Portola Plaza, Monterey, CA'
var SHUTTLE_TIMES = '[Times]';             // for example: '3:00 and 3:30 PM'
//
// To check them anytime, run from the Apps Script editor:
//   countdownDryRun:  lists who would get each email. Sends nothing.
//   countdownPreview: sends YOU one of each (using a real RSVP). Sends nothing to guests.
var EMAIL_IMAGES = 'https://jennaliam.info/images/email/';
var WEDDING_OVER = new Date('2027-07-25T07:00:00Z');  // midnight after July 24, Pacific
var COUNTDOWN_EMAILS = [
  // sendAt is 8 AM Pacific on that day
  { name: 'Traveling to Monterey', column: 17, header: 'travel email', sendAt: new Date('2027-05-15T15:00:00Z'), compose: composeTravelEmail },
  { name: 'Last call for changes', column: 18, header: 'last call email', sendAt: new Date('2027-07-07T15:00:00Z'), stopAt: EDIT_DEADLINE, compose: composeLastCallEmail },
  { name: 'See you this weekend', column: 19, header: 'weekend email', sendAt: new Date('2027-07-19T15:00:00Z'), compose: composeWeekendEmail }
];

// Runs from the 10-minute timer. Sends any countdown email whose day has come
// to every RSVP that hasn't gotten it yet.
function sendCountdownEmails() {
  var now = new Date();
  var due = COUNTDOWN_EMAILS.filter(function (c) {
    return now >= c.sendAt && now < (c.stopAt || WEDDING_OVER);
  });
  if (!due.length) return;
  var sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(RESPONSE_SHEET);
  due.forEach(function (c) {
    if (!sheet.getRange(1, c.column).getValue()) sheet.getRange(1, c.column).setValue(c.header);
    countdownTargets(c.column).forEach(function (t) {
      sendOrQueue(t.email, c.compose(t));
      t.rows.forEach(function (row) { sheet.getRange(row, c.column).setValue(new Date()); });
      SpreadsheetApp.flush();
    });
  });
}

// Every RSVP with someone coming that hasn't gotten this email yet. If the
// same person RSVPed for the same party more than once, only their latest
// RSVP counts.
function countdownTargets(column) {
  var values = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(RESPONSE_SHEET).getDataRange().getValues();
  var byCode = {}, order = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    var code = r[CODE_COLUMN - 1];
    if (!r[2] || !code) continue;
    if (!byCode[code]) {
      byCode[code] = { code: code, partyId: r[1], submittedBy: r[8], email: String(r[10] || '').trim(),
        guests: [], rows: [], songRequest: '', specialSong: '', done: false };
      order.push(code);
    }
    var t = byCode[code];
    t.rows.push(i + 1);
    t.guests.push({ guestId: r[2], guestName: r[3], attending: r[4], mealChoice: r[5], dietaryRestrictions: r[6] });
    t.songRequest = t.songRequest || r[7];
    t.specialSong = t.specialSong || r[9];
    if (r[column - 1]) t.done = true;
  }
  var latest = {};
  order.forEach(function (code) {
    var t = byCode[code];
    if (t.email) latest[t.email.toLowerCase() + '|' + t.partyId] = code;
  });
  return order.map(function (code) { return byCode[code]; }).filter(function (t) {
    return t.email && !t.done && isComing(t) && latest[t.email.toLowerCase() + '|' + t.partyId] === t.code;
  });
}

// "Hi Morgan," (the person who submitted the RSVP)
function countdownHello(t) {
  var submitter = t.guests.filter(function (g) { return g.guestId === t.submittedBy; })[0] || t.guests[0];
  return submitter ? 'Hi ' + String(submitter.guestName).split(' ')[0] + ',' : 'Hi there,';
}

// A place name that opens in Google Maps
function mapLink(name, address) {
  var url = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(name + (address ? ', ' + address : ''));
  return '<a href="' + url + '" style="color:#5c7a4e;text-decoration:underline;">' + escapeHtml(name) + '</a>';
}

// Small green all-caps heading, like "WEEKEND SCHEDULE"
function sectionLabel(text) {
  return '<p style="color:#5c7a4e;font-size:12px;letter-spacing:2px;text-transform:uppercase;margin:28px 0 12px;">' + escapeHtml(text) + '</p>';
}

function emailIcon(name, size) {
  return '<img src="' + EMAIL_IMAGES + 'icon-' + name + '.png" width="' + size + '" height="' + size + '" alt="" ' +
    'style="display:block;width:' + size + 'px;height:' + size + 'px;border:0;">';
}

// The weekend schedule as a timeline: date, a dot on a line, then the event.
// The rehearsal dinner only shows if someone in the party is going to it.
function scheduleSection(t, label) {
  var rehearsal = t.guests.some(function (g) { return g.attending === 'wedding-and-rehearsal'; });
  var events = [
    { dow: 'Thu', day: '22', title: 'Welcome dinner', time: '6:00 PM', place: 'Gianni’s Pizza', address: '725 Lighthouse Ave, Monterey, CA' },
    { dow: 'Fri', day: '23', title: 'Rehearsal dinner', time: '5:30 PM', place: 'The Fish Hopper', address: '700 Cannery Row, Monterey, CA', rehearsalOnly: true },
    { dow: 'Sat', day: '24', title: 'Ceremony & reception', time: CEREMONY_TIME, place: 'Fairview Laguna Seca', address: '10520 York Road, Monterey, CA' },
    { dow: 'Sun', day: '25', title: 'Picnic at Lover’s Point', time: '11:30 AM', place: 'Lover’s Point Park, Pacific Grove', address: '631 Ocean View Blvd, Pacific Grove, CA' }
  ].filter(function (ev) { return rehearsal || !ev.rehearsalOnly; });
  var rows = events.map(function (ev, i) {
    var last = i === events.length - 1;
    return '<tr>' +
      '<td width="40" valign="top" align="center" style="padding:0 8px 0 0;">' +
        '<div style="font-size:11px;line-height:14px;letter-spacing:1px;color:#5c7a4e;text-transform:uppercase;">' + ev.dow + '</div>' +
        '<div style="font-family:Georgia,serif;font-size:22px;line-height:26px;color:#2c3e2d;">' + ev.day + '</div></td>' +
      '<td width="12" valign="top" align="center" style="padding:0 14px 0 0;">' +
        '<div style="width:10px;height:10px;border-radius:5px;background:#7a9a6d;margin:8px auto 0;font-size:0;line-height:0;">&nbsp;</div>' +
        (last ? '' : '<div style="width:2px;height:40px;background:#d6dfd1;margin:4px auto 0;font-size:0;line-height:0;">&nbsp;</div>') +
      '</td>' +
      '<td valign="top" style="padding:2px 0 ' + (last ? '0' : '20px') + ';">' +
        '<div style="font-size:15px;line-height:21px;color:#2c3e2d;font-weight:bold;">' + escapeHtml(ev.title) + '</div>' +
        '<div style="font-size:13px;line-height:19px;color:#6b6b6b;">' + escapeHtml(ev.time) + ' &middot; ' + mapLink(ev.place, ev.address) + '</div></td>' +
    '</tr>';
  }).join('');
  var text = label.toUpperCase() + '\n' + events.map(function (ev) {
    return '  ' + ev.dow + ' ' + ev.day + ': ' + ev.title + ', ' + ev.time + ', ' + ev.place;
  }).join('\n');
  return {
    html: sectionLabel(label) + '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">' + rows + '</table>',
    text: text
  };
}

// Cards with an icon, a title, and a line or two, two to a row.
//   tiles: [{ icon, title, html, text }]
function tileGrid(tiles) {
  var cell = function (tile) {
    return '<td width="48%" valign="top" style="width:48%;background:#f6f4f0;border-radius:8px;padding:16px;">' +
      emailIcon(tile.icon, 28) +
      '<div style="font-size:14px;line-height:20px;color:#2c3e2d;font-weight:bold;margin:6px 0 4px;">' + escapeHtml(tile.title) + '</div>' +
      '<div style="font-size:13px;line-height:19px;color:#6b6b6b;">' + tile.html + '</div></td>';
  };
  var rows = [];
  for (var i = 0; i < tiles.length; i += 2) {
    if (i) rows.push('<tr><td colspan="3" height="10" style="height:10px;font-size:0;line-height:0;">&nbsp;</td></tr>');
    rows.push('<tr>' + cell(tiles[i]) + '<td width="10" style="width:10px;min-width:10px;font-size:0;line-height:0;">&nbsp;</td>' +
      (tiles[i + 1] ? cell(tiles[i + 1]) : '<td width="48%"></td>') + '</tr>');
  }
  return '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-collapse:separate;">' + rows.join('') + '</table>';
}

function tilesText(tiles) {
  return tiles.map(function (t) { return '  ' + t.title + ': ' + t.text; }).join('\n');
}

// May 15: "Traveling to Monterey for our wedding"
function composeTravelEmail(t) {
  var schedule = scheduleSection(t, 'Weekend schedule');
  var tiles = [
    { icon: 'plane', title: 'MRY is the closest airport',
      html: mapLink('Monterey Regional Airport', '200 Fred Kane Dr, Monterey, CA') + ' is 20 minutes from downtown Monterey. SJC and SFO are 1.5 to 2 hours away.',
      text: 'Monterey Regional Airport is 20 minutes from downtown Monterey. SJC and SFO are 1.5 to 2 hours away.' },
    { icon: 'shuttle', title: 'Shuttles on the day',
      html: 'We’ll run shuttles to and from ' + mapLink('Fairview Laguna Seca', '10520 York Road, Monterey, CA') + '. There’s free parking too.',
      text: 'We’ll run shuttles to and from Fairview Laguna Seca. There’s free parking too.' },
    { icon: 'bed', title: 'Our room block',
      html: mapLink('Portola Hotel & Spa', 'Two Portola Plaza, Monterey, CA') + ', $309/night. Book by June 23.' +
        '<br><a href="' + ROOM_BLOCK_URL + '" style="color:#5c7a4e;text-decoration:underline;display:inline-block;margin-top:6px;">Book at group rate</a>',
      text: 'Portola Hotel & Spa, $309/night. Book by June 23: ' + ROOM_BLOCK_URL },
    { icon: 'hanger', title: 'Cocktail attire', html: 'Evenings can get chilly, so bring a jacket.', text: 'Evenings can get chilly, so bring a jacket.' }
  ];
  return buildGuestEmail({
    subject: 'Traveling to Monterey for our wedding',
    hello: countdownHello(t),
    paragraphs: ['We can’t wait to see you in July! Here’s everything you need for the trip.'],
    body: {
      html: schedule.html + sectionLabel('Travel tips') + tileGrid(tiles),
      text: schedule.text + '\n\nTRAVEL TIPS\n' + tilesText(tiles)
    },
    buttonText: 'See travel details',
    link: 'https://jennaliam.info/travel',
    footnote: 'Things to do while you’re in town',
    footnoteLink: 'https://jennaliam.info/things-to-do'
  });
}

// July 7: "Last chance to update your RSVP"
function composeLastCallEmail(t) {
  var rows = t.guests.map(function (g) {
    var detail = g.attending === 'no' ? 'Can’t make it'
      : ['Coming'].concat(g.mealChoice ? [g.mealChoice] : [], g.dietaryRestrictions ? ['Dietary notes: ' + g.dietaryRestrictions] : []).join(' · ');
    return [g.guestName, detail];
  });
  if (t.songRequest) rows.push(['Song request', t.songRequest]);
  if (t.specialSong) rows.push(['Special song', t.specialSong]);
  var card = '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-collapse:separate;margin:8px 0 4px;">' +
    '<tr><td style="background:#f6f4f0;border-radius:8px;padding:18px;">' +
      '<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 10px;"><tr>' +
        '<td style="padding:0 8px 0 0;">' + emailIcon('lock', 20) + '</td>' +
        '<td style="font-size:12px;letter-spacing:1.5px;color:#5c7a4e;font-weight:bold;">LOCKS JULY 14</td></tr></table>' +
      rows.map(function (r) {
        return '<div style="border-top:1px solid #e8e4df;padding:10px 0;">' +
          '<div style="font-size:15px;line-height:21px;color:#2c3e2d;font-weight:bold;">' + escapeHtml(r[0]) + '</div>' +
          '<div style="font-size:14px;line-height:20px;color:#6b6b6b;">' + escapeHtml(r[1]) + '</div></div>';
      }).join('') +
    '</td></tr></table>';
  return buildGuestEmail({
    subject: 'Last chance to update your RSVP',
    hello: countdownHello(t),
    paragraphs: ['Dinner choices and your other RSVP form answers lock on July 14, so take a quick look and make sure everything’s right.'],
    body: { html: card, text: rows.map(function (r) { return '  ' + r[0] + ': ' + r[1]; }).join('\n') },
    buttonText: 'View your RSVP',
    link: RSVP_PAGE_URL + '?code=' + t.code,
    footnote: 'Plans changed and someone can’t make it? Just reply to this email.'
  });
}

// July 19: "See you this weekend!"
function composeWeekendEmail(t) {
  var schedule = scheduleSection(t, 'Schedule');
  var pickup = SHUTTLE_PICKUP_ADDRESS ? mapLink(SHUTTLE_PICKUP, SHUTTLE_PICKUP_ADDRESS) : escapeHtml(SHUTTLE_PICKUP);
  var tiles = [
    { icon: 'sun', title: 'Weather', html: 'Highs around 70°, evenings in the upper 50s.', text: 'Highs around 70°, evenings in the upper 50s.' },
    { icon: 'shuttle', title: 'Shuttles',
      html: pickup + ' &middot; ' + escapeHtml(SHUTTLE_TIMES) + '. Rides to and from downtown Monterey.',
      text: SHUTTLE_PICKUP + ' · ' + SHUTTLE_TIMES + '. Rides to and from downtown Monterey.' }
  ];
  var packing = ['A jacket or wrap for the evening', 'Shoes you can dance in', 'Beach things for Sunday’s picnic'];
  var checklist = '<table role="presentation" cellspacing="0" cellpadding="0" border="0">' + packing.map(function (item) {
    return '<tr><td valign="middle" style="padding:0 10px 10px 0;">' + emailIcon('check', 22) + '</td>' +
      '<td valign="middle" style="padding:0 0 10px;font-size:15px;line-height:22px;color:#3a3a3a;">' + escapeHtml(item) + '</td></tr>';
  }).join('') + '</table>';
  return buildGuestEmail({
    subject: 'See you this weekend!',
    hero: EMAIL_IMAGES + 'weekend-header.jpg',
    hello: countdownHello(t),
    paragraphs: ['We’re so excited to see you soon! Here’s what to know for the weekend.'],
    body: {
      html: schedule.html + sectionLabel('FYIs') + tileGrid(tiles) + sectionLabel('Don’t forget') + checklist,
      text: schedule.text + '\n\nFYIS\n' + tilesText(tiles) + '\n\nDON’T FORGET\n' + packing.map(function (p) { return '  ' + p; }).join('\n')
    },
    buttonText: 'See all FAQs',
    link: 'https://jennaliam.info/travel#faqs',
    footnote: 'Questions? Just reply to this email.'
  });
}

// Lists who would get each countdown email (if it went out today). Sends nothing.
function countdownDryRun() {
  COUNTDOWN_EMAILS.forEach(function (c) {
    var targets = countdownTargets(c.column);
    console.log(c.name + ' (' + Utilities.formatDate(c.sendAt, 'America/Los_Angeles', 'MMM d, yyyy') + '): ' + targets.length + ' emails');
    targets.forEach(function (t) {
      var rehearsal = t.guests.some(function (g) { return g.attending === 'wedding-and-rehearsal'; });
      console.log('    ' + t.email + (rehearsal ? '  (sees rehearsal dinner)' : ''));
    });
  });
  console.log('Nothing was sent.');
}

// Sends you one of each countdown email, using a real RSVP. Sends nothing to guests.
function countdownPreview() {
  var me = Session.getActiveUser().getEmail();
  COUNTDOWN_EMAILS.forEach(function (c) {
    var targets = countdownTargets(c.column);
    // Prefer an RSVP going to the rehearsal dinner, so the preview shows every event
    var t = targets.filter(function (x) { return x.guests.some(function (g) { return g.attending === 'wedding-and-rehearsal'; }); })[0] || targets[0];
    if (!t) return;
    var email = c.compose(t);
    email.subject = '(Preview for ' + t.email + ') ' + email.subject;
    sendComposedEmail(me, email);
  });
  console.log('Sent you a preview of each countdown email. Nothing was sent to guests.');
}

/* ---------- Wedding party stay form (jennaliam.info/stay) ---------- */
// An anonymous form for the wedding party about where they'd like to stay.
// Answers go to the "Wedding party stay" tab (made automatically the first
// time). To keep it anonymous, nothing about the person is saved, and the
// sheet records only the date, not the time, so an answer can't be matched
// to when someone got the link.
var STAY_SHEET = 'Wedding party stay';
var STAY_COLUMNS = ['Date', 'Nights', 'Optional events', 'Bringing a partner or +1', 'Getting there',
  'Car while there', 'First choice', 'Also open to', 'Budget per night', 'Must-haves', 'Anything else', 'Response ID'];

function submitStaySurvey(data) {
  var a = data.answers || {};
  // Lists become "A, B, C". Anything starting with = + - @ gets a leading '
  // so the spreadsheet shows it as text instead of treating it as a formula.
  var cell = function (v) {
    var s = (Array.isArray(v) ? v.join(', ') : String(v || '')).slice(0, 2000);
    return /^[=+\-@]/.test(s) ? "'" + s : s;
  };
  var id = String(data.id || '').replace(/[^a-z0-9]/gi, '').slice(0, 40);
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sheet = ss.getSheetByName(STAY_SHEET);
    if (!sheet) {
      sheet = ss.insertSheet(STAY_SHEET);
      sheet.appendRow(STAY_COLUMNS);
      sheet.setFrozenRows(1);
    }
    // Keep answers as plain text. Otherwise the spreadsheet reads a single
    // night like "Sat, July 24" as a date and changes it.
    sheet.getRange('B:L').setNumberFormat('@');
    // The page sends a backup copy if Google is slow to answer. Each set of
    // answers has a random ID (not tied to anyone), so a copy isn't saved twice.
    if (id && sheet.getLastRow() > 1) {
      var ids = sheet.getRange(2, STAY_COLUMNS.length, sheet.getLastRow() - 1, 1).getValues();
      for (var i = 0; i < ids.length; i++) {
        if (ids[i][0] === id) return jsonResponse({ success: true });
      }
    }
    sheet.appendRow([
      Utilities.formatDate(new Date(), 'America/Los_Angeles', 'MMM d, yyyy'),
      cell(a.nights), cell(a.events), cell(a.partner), cell(a.travel), cell(a.car),
      cell(a.firstChoice), cell(a.openTo), cell(a.budget), cell(a.mustHaves), cell(a.notes), id
    ]);
  } finally {
    lock.releaseLock();
  }
  return jsonResponse({ success: true });
}

// The invite email for the form. The wedding party's addresses are kept in
// Project Settings > Script properties as WEDDING_PARTY_EMAILS (separated by
// commas), not in this code, so they stay out of the public website files.
// Run from the Apps Script editor:
//   stayInvitePreview: sends YOU a copy to check.
//   stayInviteSend:    sends it as one group email to everyone in
//                      WEDDING_PARTY_EMAILS who hasn't gotten it yet. To send
//                      a second batch, add the new addresses to the list and
//                      run it again: only the new people get it.
function composeStayInvite() {
  return buildGuestEmail({
    subject: 'For wedding party only: Where should we all stay?',
    hello: 'Hey y’all,',
    paragraphs: [
      'We’re so grateful to have you in our wedding party! We’re starting to plan where everyone will stay in Monterey for the weekend, and we want it to work for all of your plans and budgets.',
      'Could you fill out this quick form by Sunday, November 22? It’s anonymous (so please be honest) and should take about 3 minutes.'
    ],
    buttonText: 'Fill out form',
    link: 'https://jennaliam.info/stay'
  });
}

function stayInvitePreview() {
  var me = Session.getActiveUser().getEmail();
  var email = composeStayInvite();
  email.subject = '(Preview) ' + email.subject;
  sendComposedEmail(me, email);
  console.log('Sent you a preview. Nothing was sent to the wedding party.');
}

function stayInviteSend() {
  var props = PropertiesService.getScriptProperties();
  var list = function (v) {
    return String(v || '').toLowerCase().split(/[,\s]+/).filter(function (x) { return x.indexOf('@') > 0; });
  };
  var all = list(props.getProperty('WEDDING_PARTY_EMAILS'));
  if (!all.length) {
    console.log('Add WEDDING_PARTY_EMAILS in Project Settings > Script properties first (addresses separated by commas).');
    return;
  }
  // Who already got it (saved after each send), so no one gets it twice
  var already = list(props.getProperty('STAY_INVITE_SENT_TO'));
  var to = all.filter(function (x) { return already.indexOf(x) < 0; });
  if (!to.length) {
    console.log('Everyone in WEDDING_PARTY_EMAILS already has it, so nothing was sent.');
    return;
  }
  sendComposedEmail(to.join(','), composeStayInvite());
  props.setProperty('STAY_INVITE_SENT_TO', already.concat(to).join(','));
  console.log('Sent to ' + to.length + ' people as one group email: ' + to.join(', '));
}

/* ---------- GET: Look up an RSVP from an email link ---------- */
// Everything the Your RSVP page shows for the RSVP with this private code:
// each person's answers, the optional answers (songs, photos, map pin), and
// whether the deadlines for changes have passed.

function getRsvpByCode(code) {
  if (!code) return jsonResponse({ error: 'Missing code' });
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var rows = ss.getSheetByName(RESPONSE_SHEET).getDataRange().getValues();

  var partyId = null, submittedBy = null, answers = {};
  var songRequest = '', specialSong = '', photoIds = '';
  for (var i = 1; i < rows.length; i++) {
    var r = rows[i];
    if (r[CODE_COLUMN - 1] !== code) continue;
    partyId = r[1];          // B: partyId
    submittedBy = r[8];      // I: submittedBy
    answers[r[2]] = {        // C: guestId
      guestName: r[3], attending: r[4], mealChoice: r[5], dietaryRestrictions: r[6]
    };
    songRequest = songRequest || r[7];
    specialSong = specialSong || r[9];
    photoIds = photoIds || r[PHOTOS_COLUMN - 1];
  }
  if (!partyId) return jsonResponse({ error: 'Not found' });

  var guests = ss.getSheetByName(GUEST_SHEET).getDataRange().getValues();
  var members = [], partnershipStatus = '';
  for (var j = 1; j < guests.length; j++) {
    var row = guests[j];
    if (row[1] !== partyId) continue;
    if (row[0] === submittedBy) partnershipStatus = row[6] || '';
    var a = answers[row[0]];
    members.push({
      guestId: signId(row[0]),
      displayName: a ? a.guestName : row[2],
      relationship: String(row[3]).toLowerCase(),
      hasResponded: row[4] === true || String(row[4]).toUpperCase() === 'TRUE',
      rehearsalDinner: row[7] === true || String(row[7]).toUpperCase() === 'TRUE',
      inCode: !!a,
      attending: a ? a.attending : '',
      mealChoice: a ? a.mealChoice : '',
      dietaryRestrictions: a ? a.dietaryRestrictions : ''
    });
  }

  var photos = splitIds(photoIds).map(function (id) {
    return { id: id, url: 'https://drive.google.com/thumbnail?id=' + id + '&sz=w400' };
  });
  var pin = pinForCode(code);
  var now = new Date();

  return jsonResponse({
    partyId: signId(partyId),
    submittedBy: signId(submittedBy),
    partnershipStatus: partnershipStatus,
    members: members,
    songRequest: songRequest,
    specialSong: specialSong,
    photos: photos,
    pin: pin ? { city: pin.city } : null,
    attendanceOpen: now < ATTENDANCE_DEADLINE,
    editsOpen: now < EDIT_DEADLINE
  });
}

function splitIds(value) {
  return String(value || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
}

// The Responses rows for one RSVP: { rows (sheet values), rowNumbers: { guestId: row } }
function rowsForCode(sheet, code) {
  var values = sheet.getDataRange().getValues();
  var rowNumbers = {}, first = null;
  for (var i = 1; i < values.length; i++) {
    if (values[i][CODE_COLUMN - 1] !== code) continue;
    rowNumbers[values[i][2]] = i;
    if (first === null) first = i;
  }
  return { values: values, rowNumbers: rowNumbers, first: first };
}

/* ---------- POST: Change an RSVP (from the Your RSVP page) ---------- */
// Updates the RSVP's rows in the Responses tab (in place, so each guest
// still has one row). Only the fields sent are changed:
//   data: { code, guests: [{ guestId, attending, mealChoice,
//           dietaryRestrictions, guestName (for a +1) }], songRequest, specialSong }
// Switching between yes and no closes May 24; everything else July 14.
// Afterward, the guest gets an updated copy and Jenna & Liam get an email
// listing what changed.

function updateRsvp(data) {
  var code = String(data.code || '');
  if (!/^[a-f0-9]{16,64}$/.test(code)) return jsonResponse({ error: 'Bad code' });
  var now = new Date();
  if (now >= EDIT_DEADLINE) return jsonResponse({ error: 'closed' });

  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var sheet = ss.getSheetByName(RESPONSE_SHEET);
  var guestSheet = ss.getSheetByName(GUEST_SHEET);
  var changes = [];          // [person, "Dinner: Chicken → Salmon"]
  var comingChange = 0, cantChange = 0, attendanceChanged = false, kidsMealsDropped = 0;
  var info;

  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var found = rowsForCode(sheet, code);
    if (found.first === null) return jsonResponse({ error: 'Not found' });
    var values = found.values;

    (data.guests || []).forEach(function (g) {
      var i = found.rowNumbers[g.guestId];
      if (i === undefined) return;  // only people on this RSVP
      var row = values[i];
      var name = row[3];
      var personChanges = [];

      // A +1's name
      if (g.guestName && String(g.guestName).trim() && String(g.guestName).trim() !== String(row[3])) {
        var newName = String(g.guestName).trim().slice(0, 80);
        personChanges.push('Name: ' + row[3] + ' → ' + newName);
        sheet.getRange(i + 1, 4).setValue(newName);
        updatePlusOneName(guestSheet, g.guestId, newName);
        row[3] = newName;
        name = newName;
      }
      // Coming or not (until May 24)
      if (g.attending !== undefined && g.attending !== row[4] && now < ATTENDANCE_DEADLINE) {
        var wasComing = row[4] && row[4] !== 'no', nowComing = g.attending !== 'no';
        personChanges.push(attendingLabel(row[4]) + ' → ' + attendingLabel(g.attending));
        sheet.getRange(i + 1, 5).setValue(g.attending);
        comingChange += (nowComing ? 1 : 0) - (wasComing ? 1 : 0);
        cantChange += (g.attending === 'no' ? 1 : 0) - (row[4] === 'no' ? 1 : 0);
        attendanceChanged = true;
        row[4] = g.attending;
        if (!nowComing && /kids/i.test(String(row[5]))) kidsMealsDropped++;
        if (!nowComing && row[5]) {  // no dinner for someone who isn't coming
          sheet.getRange(i + 1, 6).setValue('');
          row[5] = '';
        }
      }
      // Dinner and dietary notes
      if (g.mealChoice !== undefined && row[4] !== 'no' && String(g.mealChoice) !== String(row[5])) {
        personChanges.push('Dinner: ' + (row[5] || 'none') + ' → ' + (g.mealChoice || 'none'));
        sheet.getRange(i + 1, 6).setValue(g.mealChoice);
        row[5] = g.mealChoice;
      }
      if (g.dietaryRestrictions !== undefined && String(g.dietaryRestrictions) !== String(row[6])) {
        personChanges.push('Dietary notes: ' + (row[6] || 'none') + ' → ' + (g.dietaryRestrictions || 'none'));
        sheet.getRange(i + 1, 7).setValue(g.dietaryRestrictions);
        row[6] = g.dietaryRestrictions;
      }
      if (personChanges.length) changes.push([name, personChanges.join(' · ')]);
    });

    // Songs (saved on every row of the RSVP)
    var rowList = Object.keys(found.rowNumbers).map(function (k) { return found.rowNumbers[k]; });
    var firstRow = values[found.first];
    [['songRequest', 8, 7, 'Song requests'], ['specialSong', 10, 9, 'Special song']].forEach(function (f) {
      if (data[f[0]] === undefined) return;
      var current = '';
      rowList.forEach(function (i) { current = current || values[i][f[2]]; });
      var next = String(data[f[0]] || '').trim().slice(0, 500);
      if (next === String(current || '')) return;
      changes.push([f[3], (current || 'none') + ' → ' + (next || 'none')]);
      rowList.forEach(function (i) { sheet.getRange(i + 1, f[1]).setValue(next); values[i][f[2]] = next; });
    });
    SpreadsheetApp.flush();

    // What the emails need
    var guests = rowList.map(function (i) {
      var r = values[i];
      return { guestId: r[2], guestName: r[3], attending: r[4], mealChoice: r[5], dietaryRestrictions: r[6] };
    });
    var submitter = guests.filter(function (g) { return g.guestId === firstRow[8]; })[0] || guests[0];
    var song = '', special = '';
    rowList.forEach(function (i) { song = song || values[i][7]; special = special || values[i][9]; });
    info = { guests: guests, submitter: submitter, email: firstRow[10], songRequest: song, specialSong: special };
  } finally {
    lock.releaseLock();
  }

  if (!changes.length) return jsonResponse({ success: true, changed: false });

  // Updated copy for the guest, and the list of changes for Jenna & Liam.
  // (If an email fails, the changes are still saved.)
  var anyoneComing = info.guests.some(function (g) { return g.attending && g.attending !== 'no'; });
  try {
    if (info.email) {
      sendOrQueue(info.email, composeUpdateEmail({
        firstName: String(info.submitter.guestName).split(' ')[0],
        guests: info.guests, songRequest: info.songRequest, specialSong: info.specialSong,
        link: RSVP_PAGE_URL + '?code=' + code
      }));
    }
  } catch (err) {
    console.error('Update email failed: ' + err);
  }
  try {
    var who = info.submitter.guestName;
    var size = info.guests.length;
    var counts = null;
    if (attendanceChanged) {
      counts = rsvpCounts();
      counts.change = { coming: comingChange, cant: cantChange };
    }
    var allCant = attendanceChanged && !anyoneComing;
    notifyCouple(buildCoupleEmail({
      subject: 'RSVP change: ' + partyLabel(who, size) + (allCant ? ' can’t make it' : ''),
      heading: 'RSVP change',
      counts: counts,
      intro: allCant
        ? who + ' changed ' + (size > 1 ? 'their party’s RSVP' : 'their RSVP') + ' to can’t make it on ' + nowLabel() + '.'
        : who + ' updated ' + (size > 1 ? 'their party’s RSVP' : 'their RSVP') + ' on ' + nowLabel() + '. Here’s what changed:',
      rows: changes,
      closing: allCant
        ? 'That’s ' + Math.abs(comingChange) + ' fewer ' + (Math.abs(comingChange) === 1 ? 'guest' : 'guests') +
          (kidsMealsDropped ? ', including ' + kidsMealsDropped + ' kids’ ' + (kidsMealsDropped === 1 ? 'meal' : 'meals') : '') + '.'
        : 'Everything else stayed the same. Their full RSVP is in the Responses tab.'
    }));
  } catch (err) {
    console.error('Change notification failed: ' + err);
  }
  return jsonResponse({ success: true, changed: true });
}

// When a +1's name changes, update it on the GuestList tab too
function updatePlusOneName(guestSheet, guestId, name) {
  var data = guestSheet.getDataRange().getValues();
  for (var j = 1; j < data.length; j++) {
    if (data[j][0] === guestId) {
      if (String(data[j][3]).toLowerCase() === 'plusone') {
        guestSheet.getRange(j + 1, 3).setValue(name);
        forgetGuestIndex();
      }
      return;
    }
  }
}

/* ---------- Already RSVPed: email them a private link ---------- */

// The latest RSVP row for a guest that has an email address on it
function latestRsvpRowFor(values, guestId) {
  for (var i = values.length - 1; i >= 1; i--) {
    if (values[i][2] === guestId && values[i][10] && values[i][CODE_COLUMN - 1]) return values[i];
  }
  return null;
}

// "m••••@gmail.com", so guests know which inbox to check without the page
// showing the whole address
function maskEmail(email) {
  var parts = String(email).split('@');
  if (parts.length !== 2) return '';
  return parts[0].charAt(0) + '••••@' + parts[1];
}

// GET: which email address the link would go to (partly hidden)
function rsvpLinkHint(guestId) {
  var values = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(RESPONSE_SHEET).getDataRange().getValues();
  var row = latestRsvpRowFor(values, guestId);
  if (!row) return jsonResponse({ error: 'no-email' });
  return jsonResponse({ masked: maskEmail(row[10]) });
}

// POST: email the link (to the address used for their RSVP). Limited to a
// few times an hour per guest, so it can't be used to flood anyone's inbox.
function sendRsvpLink(data) {
  var guestId = String(data.guestId || '');
  var cache = CacheService.getScriptCache();
  var key = 'rsvplink_' + guestId;
  var sent = Number(cache.get(key) || 0);
  if (sent >= 3) return jsonResponse({ error: 'too-many' });
  cache.put(key, String(sent + 1), 3600);

  var values = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(RESPONSE_SHEET).getDataRange().getValues();
  var row = latestRsvpRowFor(values, guestId);
  if (!row) return jsonResponse({ error: 'no-email' });
  var code = row[CODE_COLUMN - 1];
  // Say hi to whoever owns the inbox (the person who submitted the RSVP)
  var firstName = '', anyoneComing = false;
  for (var i = 1; i < values.length; i++) {
    if (values[i][CODE_COLUMN - 1] !== code) continue;
    if (values[i][2] === row[8]) firstName = String(values[i][3]).split(' ')[0];
    if (values[i][4] && values[i][4] !== 'no') anyoneComing = true;
  }
  // If Gmail can't send it right now, it waits in the outbox and goes out soon
  sendOrQueue(row[10], composeLinkEmail({ firstName: firstName, anyoneComing: anyoneComing, link: RSVP_PAGE_URL + '?code=' + code }));
  return jsonResponse({ success: true });
}

/* ---------- POST: Submit Optional Answers (part 2 of the form) ---------- */
// The RSVP is saved first (part 1). If guests answer the optional music
// questions afterward, this fills in the song columns on their most recent
// rows in the Responses tab, so everything stays in one place.
//   data: { partyId, guestIds: [...], songRequest, specialSong }
// Blank answers are ignored, so they never erase something already saved.

function submitExtras(data) {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var responseSheet = ss.getSheetByName(RESPONSE_SHEET);
  var rows = responseSheet.getDataRange().getValues();
  var guestIds = data.guestIds || [];

  for (var g = 0; g < guestIds.length; g++) {
    // Find this guest's most recent response row (search from the bottom)
    for (var r = rows.length - 1; r >= 1; r--) {
      if (rows[r][2] === guestIds[g] && rows[r][1] === data.partyId) {   // C: guestId, B: partyId
        if (data.songRequest) responseSheet.getRange(r + 1, 8).setValue(data.songRequest);   // H: songRequest
        if (data.specialSong) responseSheet.getRange(r + 1, 10).setValue(data.specialSong);  // J: specialSong
        break;
      }
    }
  }

  return jsonResponse({ success: true });
}

/* ---------- POST: Upload Photo ---------- */
// With the RSVP's code, the photo is named after the guest (like
// "Morgan Lee 2.jpg", so you can tell who sent what in Drive) and saved to
// their RSVP, so they can see and remove it on their Your RSVP page.

function uploadPhoto(data) {
  var folder = DriveApp.getFolderById(PHOTO_FOLDER_ID);
  var decoded = Utilities.base64Decode(data.base64Data);
  var code = /^[a-f0-9]{16,64}$/.test(data.code || '') ? data.code : '';
  var sheet = code ? SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(RESPONSE_SHEET) : null;
  var found = code ? rowsForCode(sheet, code) : null;
  if (found && found.first === null) found = null;

  var fileName = data.fileName;
  if (found) {
    var first = found.values[found.first];
    var name = String(first[3]);
    for (var k in found.rowNumbers) {
      if (k === first[8]) name = String(found.values[found.rowNumbers[k]][3]);  // the person who RSVPed
    }
    var ext = (String(data.fileName).match(/\.[A-Za-z0-9]+$/) || ['.jpg'])[0];
    fileName = name + ' ' + (splitIds(first[PHOTOS_COLUMN - 1]).length + 1) + ext;
  }
  var file = folder.createFile(Utilities.newBlob(decoded, data.mimeType, fileName));
  try {
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);  // so thumbnails show
  } catch (e) {}

  if (found) {
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      var cell = sheet.getRange(found.first + 1, PHOTOS_COLUMN);
      var ids = splitIds(cell.getValue());
      ids.push(file.getId());
      cell.setValue(ids.join(','));
      if (!sheet.getRange(1, PHOTOS_COLUMN).getValue()) sheet.getRange(1, PHOTOS_COLUMN).setValue('photoIds');
    } finally {
      lock.releaseLock();
    }
  }

  return jsonResponse({
    success: true,
    fileId: file.getId(),
    fileUrl: file.getUrl()
  });
}

// POST: remove one of the guest's photos (moved to Drive's trash, so it can
// still be recovered). Only photos saved to this RSVP can be removed.
function removePhoto(data) {
  var code = String(data.code || '');
  if (!/^[a-f0-9]{16,64}$/.test(code)) return jsonResponse({ error: 'Bad code' });
  var sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(RESPONSE_SHEET);
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var found = rowsForCode(sheet, code);
    if (found.first === null) return jsonResponse({ error: 'Not found' });
    var cell = sheet.getRange(found.first + 1, PHOTOS_COLUMN);
    var ids = splitIds(cell.getValue());
    if (ids.indexOf(data.fileId) === -1) return jsonResponse({ error: 'Not found' });
    try {
      DriveApp.getFileById(data.fileId).setTrashed(true);
    } catch (e) {}
    cell.setValue(ids.filter(function (id) { return id !== data.fileId; }).join(','));
  } finally {
    lock.releaseLock();
  }
  return jsonResponse({ success: true });
}

/* ---------- Guest map pins ---------- */
// (Moved here from the separate "Guest pins" project, so a pin can be linked
// to the RSVP that added it.) Pins can only be removed by:
//   - the guest, from their Your RSVP page (using their RSVP's code), or
//   - the browser that just added it (the Undo button), using a private key
//     only that browser was given.

function pinsSheet() {
  return SpreadsheetApp.openById(PINS_SPREADSHEET_ID).getSheetByName(PINS_SHEET);
}

// GET: all pins for the map (no codes or keys)
function getPins() {
  var data = pinsSheet().getDataRange().getValues();
  var pins = [];
  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    if (row[1] && row[2] && row[3]) {
      pins.push({ name: row[1], lat: row[2], lng: row[3], pinId: row[4], city: row[7] || '' });
    }
  }
  return jsonResponse({ pins: pins });
}

// The pin linked to an RSVP (or null)
function pinForCode(code) {
  if (!code) return null;
  try {
    var data = pinsSheet().getDataRange().getValues();
    for (var i = data.length - 1; i >= 1; i--) {
      if (data[i][5] === code) return { pinId: data[i][4], city: data[i][7] || '' };
    }
  } catch (e) {}
  return null;
}

// GET: add a pin. With an RSVP code, it replaces that RSVP's old pin (that's
// how "Move" works). Returns a private key the page can use to undo it.
function addPin(params) {
  var lat = parseFloat(params.lat), lng = parseFloat(params.lng);
  var name = String(params.name || '').trim().slice(0, 80);
  if (!name || isNaN(lat) || isNaN(lng)) return jsonResponse({ error: 'Missing details' });
  var code = /^[a-f0-9]{16,64}$/.test(params.code || '') ? params.code : '';
  var pinId = /^[a-z0-9_]{6,60}$/.test(params.pinId || '') ? params.pinId
    : 'pin_' + new Date().getTime() + '_' + Math.random().toString(36).substr(2, 9);
  var key = Utilities.getUuid().replace(/-/g, '');
  var sheet = pinsSheet();

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var data = sheet.getDataRange().getValues();
    // The same pin sent twice (a slow connection): just answer again
    for (var i = 1; i < data.length; i++) {
      if (data[i][4] === pinId) return jsonResponse({ success: true, pinId: pinId, removeKey: data[i][6] });
    }
    // Moving: take away this RSVP's old pin
    if (code) {
      for (var j = data.length - 1; j >= 1; j--) {
        if (data[j][5] === code) sheet.deleteRow(j + 1);
      }
    }
    sheet.appendRow([new Date(), name, lat, lng, pinId, code, key, String(params.city || '').slice(0, 80)]);
    if (!sheet.getRange(1, 6).getValue()) {  // label the new columns once
      sheet.getRange(1, 6, 1, 3).setValues([['rsvpCode', 'removeKey', 'city']]);
    }
  } finally {
    lock.releaseLock();
  }
  return jsonResponse({ success: true, pinId: pinId, removeKey: key });
}

// GET: remove a pin, with either its private key (Undo) or the RSVP's code
// (Your RSVP page)
function removePin(params) {
  var code = /^[a-f0-9]{16,64}$/.test(params.code || '') ? params.code : '';
  var key = String(params.key || '');
  if (!code && !key) return jsonResponse({ error: 'Not allowed' });
  var sheet = pinsSheet();
  var removed = 0;
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var data = sheet.getDataRange().getValues();
    for (var i = data.length - 1; i >= 1; i--) {
      var match = code ? data[i][5] === code : (data[i][4] === params.pinId && data[i][6] && data[i][6] === key);
      if (match) {
        sheet.deleteRow(i + 1);
        removed++;
      }
    }
  } finally {
    lock.releaseLock();
  }
  return jsonResponse(removed ? { success: true } : { error: 'Pin not found' });
}

/* ---------- GET: Get Confirmed Attendees ---------- */
// Only for guests who are coming: needs the private code of a saved RSVP with
// at least one yes on it. Without that, the lists come back empty. The guest's
// own party is left out.

function getAttendees(code) {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var responseSheet = ss.getSheetByName(RESPONSE_SHEET);
  var guestSheet = ss.getSheetByName(GUEST_SHEET);
  var responseData = responseSheet.getDataRange().getValues();
  var guestData = guestSheet.getDataRange().getValues();

  var excludeParty = null;
  for (var r = 1; r < responseData.length && code; r++) {
    var answer = responseData[r][4];  // Column E: attending
    if (responseData[r][CODE_COLUMN - 1] === code && answer && answer !== 'no') excludeParty = responseData[r][1];
  }
  if (!excludeParty) return jsonResponse({ bride: [], groom: [] });

  // Collect guestIds that are attending from Responses sheet.
  // New answers are added as new rows at the bottom, so going top to bottom,
  // each guest's latest row wins (if someone says yes, then later changes
  // to no, they come off the list).
  var attendingIds = {};
  for (var i = 1; i < responseData.length; i++) {
    var guestId = responseData[i][2];    // Column C: guestId
    var attending = responseData[i][4];  // Column E: attending
    var val = String(attending).toLowerCase();
    attendingIds[guestId] = (val === 'yes' || val === 'wedding-and-rehearsal' || val === 'wedding-only');
  }

  // Build a map of partyId -> { side, members[] } from GuestList
  var partyMap = {};
  for (var j = 1; j < guestData.length; j++) {
    var gId = guestData[j][0];          // Column A: guestId
    var partyId = guestData[j][1];      // Column B: partyId
    var displayName = guestData[j][2];  // Column C: displayName
    var relationship = guestData[j][3]; // Column D: relationship
    var side = String(guestData[j][5] || '').toLowerCase(); // Column F: side

    if (!attendingIds[gId]) continue;
    if (partyId === excludeParty) continue;

    if (!partyMap[partyId]) {
      partyMap[partyId] = { side: side || 'bride', members: [] };
    }
    // Sort priority: adults first, then children, then plus-ones
    var sortOrder = relationship === 'adult' ? 0 : (relationship === 'child' ? 1 : 2);
    // Extract last name for alphabetical sorting
    var nameParts = String(displayName).trim().split(' ');
    var lastName = nameParts.length > 1 ? nameParts[nameParts.length - 1] : nameParts[0];
    partyMap[partyId].members.push({ name: displayName, sortOrder: sortOrder, lastName: lastName.toLowerCase() });
  }

  // Group parties by side
  var bride = [];
  var groom = [];
  var partyIds = Object.keys(partyMap);
  for (var k = 0; k < partyIds.length; k++) {
    var party = partyMap[partyIds[k]];
    // Sort members within party: adults first, then children — alphabetical by last name within each group
    party.members.sort(function (a, b) {
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return a.lastName < b.lastName ? -1 : (a.lastName > b.lastName ? 1 : 0);
    });
    var names = [];
    for (var n = 0; n < party.members.length; n++) {
      names.push(party.members[n].name);
    }
    // Use the first adult's last name for sorting parties against each other
    var partyLastName = party.members[0] ? party.members[0].lastName : '';
    var entry = { names: names, sortName: partyLastName };
    if (party.side === 'groom') {
      groom.push(entry);
    } else {
      bride.push(entry);
    }
  }

  // Sort parties alphabetically by last name
  bride.sort(function (a, b) { return a.sortName < b.sortName ? -1 : (a.sortName > b.sortName ? 1 : 0); });
  groom.sort(function (a, b) { return a.sortName < b.sortName ? -1 : (a.sortName > b.sortName ? 1 : 0); });

  return jsonResponse({ bride: bride, groom: groom });
}

/* ---------- GET: Get Guest Photos ---------- */

function getPhotos() {
  var folder = DriveApp.getFolderById(PHOTO_FOLDER_ID);
  var files = folder.getFiles();
  var photos = [];

  while (files.hasNext()) {
    var file = files.next();
    var mimeType = file.getMimeType();

    // Only include image files
    if (mimeType.indexOf('image/') === 0) {
      // Make the file viewable by anyone with the link (if not already)
      try {
        file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      } catch (e) {
        // File might already be shared or we might not have permission
      }

      photos.push({
        id: file.getId(),  // not the file's name: it has the guest's name in it
        // "thumbnail" format loads reliably in <img>; "uc?export=view" often does not.
        url: 'https://drive.google.com/thumbnail?id=' + file.getId() + '&sz=w1600',
        dateCreated: file.getDateCreated().toISOString()
      });
    }
  }

  // Sort by date created (newest first)
  photos.sort(function(a, b) {
    return new Date(b.dateCreated) - new Date(a.dateCreated);
  });

  return jsonResponse({ photos: photos });
}

/* ---------- GET: Registry Items ---------- */

// How long fetched product metadata stays fresh before re-checking (hours),
// and how many product pages we'll fetch during a single request (keeps the
// registry loading fast; any remaining stale items refresh on later visits).
var META_CACHE_HOURS = 24;
var META_FETCHES_PER_CALL = 5;

function getRegistry() {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var sheet = ss.getSheetByName(REGISTRY_SHEET);
  if (!sheet) return jsonResponse({ items: [] });

  var data = sheet.getDataRange().getValues();
  var items = [];
  var fetchesDone = 0;
  var now = new Date().getTime();

  // Row 0 = headers.
  // A id | B name | C description | D link | E image | F price | G reserved
  // H–L (auto-managed): fetched title, description, image, price, fetched-at
  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    var id = row[0];
    var link = String(row[3] || '').trim();
    if (!id) continue;  // skip blank rows

    var metaName = String(row[7] || '');
    var metaDesc = String(row[8] || '');
    var metaImage = String(row[9] || '');
    var metaPrice = String(row[10] || '');
    var fetchedAt = row[11] ? new Date(row[11]).getTime() : 0;

    // Re-fetch stale metadata so titles and prices track the merchant's page
    var isStale = !fetchedAt || (now - fetchedAt) > META_CACHE_HOURS * 3600 * 1000;
    if (link && isStale && fetchesDone < META_FETCHES_PER_CALL) {
      var meta = fetchProductMeta(link);
      fetchesDone++;
      // Keep previous values if a fetch comes back empty (page blocked/down)
      metaName = meta.title || metaName;
      metaDesc = meta.description || metaDesc;
      metaImage = meta.image || metaImage;
      metaPrice = meta.price || metaPrice;
      sheet.getRange(i + 1, 8, 1, 5)
        .setValues([[metaName, metaDesc, metaImage, metaPrice, new Date()]]);
    }

    // Sheet columns B/C/E/F act as overrides; fetched metadata fills the gaps
    items.push({
      id: String(id),
      name: String(row[1] || '').trim() || metaName || 'Gift',
      description: String(row[2] || '').trim() || metaDesc,
      link: link,
      image: String(row[4] || '').trim() || metaImage,
      price: String(row[5] || '').trim() || metaPrice,
      reserved: row[6] === true || String(row[6]).toLowerCase() === 'yes' ||
                String(row[6]).toLowerCase() === 'true'
    });
  }

  return jsonResponse({ items: items });
}

// Fetch a product page and pull its title, description, preview image, and
// price from standard tags (Open Graph, JSON-LD). Some stores (notably
// Amazon) block automated fetches — use the override columns for those.
function fetchProductMeta(url) {
  var meta = { title: '', description: '', image: '', price: '' };
  try {
    var res = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      followRedirects: true,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; WeddingRegistryBot/1.0)' }
    });
    if (res.getResponseCode() >= 400) return meta;
    var html = res.getContentText();

    meta.title = decodeEntities(matchMeta(html, 'og:title') || matchTag(html, 'title'));
    meta.description = decodeEntities(matchMeta(html, 'og:description') ||
                                      matchNameMeta(html, 'description'));
    meta.image = matchMeta(html, 'og:image');

    // Price: Open Graph / product tags first, then JSON-LD "price"
    var amount = matchMeta(html, 'og:price:amount') ||
                 matchMeta(html, 'product:price:amount');
    if (!amount) {
      var ld = html.match(/"price"\s*:\s*"?([0-9][0-9.,]*)"?/);
      if (ld) amount = ld[1];
    }
    if (amount) {
      var num = parseFloat(String(amount).replace(/,/g, ''));
      if (!isNaN(num) && num > 0) {
        meta.price = '$' + (num % 1 === 0 ? num.toFixed(0) : num.toFixed(2));
      }
    }

    // Keep descriptions card-sized
    if (meta.description.length > 220) {
      meta.description = meta.description.slice(0, 217) + '…';
    }
  } catch (e) {
    // Return whatever we managed to collect
  }
  return meta;
}

// <meta property="og:x" content="..."> in either attribute order
function matchMeta(html, property) {
  var m = html.match(new RegExp('<meta[^>]+property=["\']' + property + '["\'][^>]+content=["\']([^"\']+)["\']', 'i')) ||
          html.match(new RegExp('<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']' + property + '["\']', 'i'));
  return m ? m[1] : '';
}

// <meta name="description" content="...">
function matchNameMeta(html, name) {
  var m = html.match(new RegExp('<meta[^>]+name=["\']' + name + '["\'][^>]+content=["\']([^"\']+)["\']', 'i')) ||
          html.match(new RegExp('<meta[^>]+content=["\']([^"\']+)["\'][^>]+name=["\']' + name + '["\']', 'i'));
  return m ? m[1] : '';
}

// <title>...</title>
function matchTag(html, tag) {
  var m = html.match(new RegExp('<' + tag + '[^>]*>([^<]+)</' + tag + '>', 'i'));
  return m ? m[1].trim() : '';
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, ' ');
}

/* ---------- POST: Mark Registry Item Purchased ---------- */

function markPurchased(data) {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var sheet = ss.getSheetByName(REGISTRY_SHEET);
  if (!sheet) return jsonResponse({ success: false, error: 'No registry sheet' });

  var rows = sheet.getDataRange().getValues();
  var itemName = '';
  var found = false;

  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === String(data.itemId)) {
      // Guard against a double-purchase race: reject if already reserved
      var already = rows[i][6] === true ||
                    String(rows[i][6]).toLowerCase() === 'yes' ||
                    String(rows[i][6]).toLowerCase() === 'true';
      if (already) {
        return jsonResponse({ success: false, error: 'already-reserved' });
      }
      // Use the override name if set, else the fetched product title
      itemName = String(rows[i][1] || rows[i][7] || '');
      sheet.getRange(i + 1, 7).setValue('yes');  // column G = reserved
      found = true;
      break;
    }
  }

  if (!found) return jsonResponse({ success: false, error: 'item-not-found' });

  // Record the purchase for thank-you notes
  var purchases = ss.getSheetByName(PURCHASES_SHEET);
  if (!purchases) {
    purchases = ss.insertSheet(PURCHASES_SHEET);
    purchases.appendRow(['Timestamp', 'Item ID', 'Item', 'Name', 'Email', 'Note']);
  }
  purchases.appendRow([
    new Date(),
    String(data.itemId),
    itemName,
    String(data.buyerName || ''),
    String(data.buyerEmail || ''),
    String(data.note || '')
  ]);

  return jsonResponse({ success: true });
}

/* ---------- POST: Record a Charitable Donation ---------- */

function recordDonation(data) {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var sheet = ss.getSheetByName(DONATIONS_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(DONATIONS_SHEET);
    sheet.appendRow(['Timestamp', 'Charity', 'Name', 'Amount', 'Note']);
  }
  sheet.appendRow([
    new Date(),
    String(data.charity || ''),
    String(data.name || ''),
    String(data.amount || ''),
    String(data.note || '')
  ]);

  return jsonResponse({ success: true });
}

/* ---------- Utility ---------- */

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
