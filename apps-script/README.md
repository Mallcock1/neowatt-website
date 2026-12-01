# Newsletter script

`newsletter.gs` runs in the Apps Script project attached to the sign-up Google Sheet. It
is not deployed by the website's workflow: paste it in by hand and publish it there.

## What it does

- **Sign-up** (from the form on neowatt.co.uk): adds the address as `pending` and emails
  a confirmation link.
- **Confirm / unsubscribe** (from `neowatt.co.uk/newsletter/`, where the links in our
  emails land): marks the row `confirmed` or `unsubscribed`.
- **Sending** (the Newsletter menu in the sheet): sends a Gmail draft to everyone
  confirmed, one email each, with their own unsubscribe link.

## Installing or updating it

1. Make a copy of the sheet first (File > Make a copy).
2. In the sheet: Extensions > Apps Script. Replace everything in the editor with the
   contents of `newsletter.gs`, and save.
3. Check the top of the file:
   - `SHEET_NAME` is the name of the tab that holds the list.
   - `WEB_APP_URL` is the Web app URL shown under Deploy > Manage deployments. It must
     also be the address in `src/main.js` and `public/newsletter/index.html`.
4. First time only: in the editor's left bar, Services > + > Gmail API > Add.
5. First time only: reload the sheet, then Newsletter > Set up sheet (run once), and
   approve the permissions Google asks for. This adds columns C to K and marks everyone
   already on the list as confirmed.
6. Publish: Deploy > Manage deployments > the pencil > Version: **New version** > Deploy.
   Leave "Execute as: Me" and "Who has access: Anyone". Do not use "New deployment":
   that changes the address the website posts to.

Saving the code is not enough. The website keeps using the last published version
until step 6 is done.

## Sending a newsletter

1. Write it as a Gmail draft, in the account that owns the sheet. Pictures pasted into
   the text and attached files are sent as they are. Anything in "To", "Cc" or "Bcc" is
   ignored: the list in the sheet decides who gets it.
2. The unsubscribe link is added as a footer by itself. To place it yourself, type
   `{{unsubscribe}}` in the text, or make a link whose address is `{{unsubscribe}}`.
3. In the sheet: Newsletter > Send test to me, type the draft's subject, and check the
   email that arrives.
4. Newsletter > Send to all confirmed. If it stops at the time limit or the day's
   sending allowance, run it again: nobody is sent the same draft twice.

Every subscriber gets their own full copy, so large pictures make a send slow. Keep the
whole email to a few megabytes.

Emails go from the Google account of whoever uses the menu. Confirmation emails go from
the account that published the web app.

## Housekeeping

- Never delete an unsubscribed row unless that person asks for their data to be deleted:
  the row is the record of who must not be emailed.
- Bounced addresses are not removed automatically. After a send, set the Status of any
  address that bounced to `unsubscribed`.
- Sign-ups never confirmed are deleted after 30 days, each time a newsletter is sent, or
  from Newsletter > Delete old unconfirmed sign-ups.
- The wording of the confirmation email and the footer is in `TEXT` at the top of the
  script.
