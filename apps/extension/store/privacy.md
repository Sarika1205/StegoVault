# Privacy practices (answers for the Chrome Web Store "Privacy" tab and AMO)

## Single purpose

Hide a password-protected text message inside an image, and reveal such messages, entirely on
the user's device.

## Data collection

StegoVault collects no user data. For every category in the Chrome Web Store form
(personally identifiable information, health, financial and payment, authentication,
personal communications, location, web history, user activity, website content): **not
collected**.

- No analytics, telemetry, crash reporting, or remote logging.
- No network requests of its own. The only request the extension ever makes is fetching the
  image the user right-clicked, from the site that already served it to the user, without
  cookies (`credentials: 'omit'`).
- Nothing is stored: no `storage` permission, no cookies, no IndexedDB. The image URL handed
  from the context menu to the extension page is held in memory for at most 60 seconds and
  deleted when the page reads it.
- Passwords live only in the page and its Web Worker for the duration of one operation; the
  password fields are cleared after a successful operation.

## Certifications (Chrome Web Store checkboxes)

- I do not sell or transfer user data to third parties, outside of the approved use cases. **Yes**
- I do not use or transfer user data for purposes unrelated to my item's single purpose. **Yes**
- I do not use or transfer user data to determine creditworthiness or for lending purposes. **Yes**

## Remote code

No. All JavaScript is bundled in the package. The content security policy for extension pages
is `script-src 'self'; object-src 'none'`. There is no `eval`, `new Function`, or remotely
loaded script, style or font.

## Firefox

`browser_specific_settings.gecko.data_collection_permissions.required = ["none"]`.

## Privacy policy URL

Use the repository's docs/THREAT_MODEL.md (or a short page stating the above) when publishing.
