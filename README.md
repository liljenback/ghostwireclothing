# Ghostwire Clothing

A static e-commerce site built with [Eleventy](https://www.11ty.dev/) and Handlebars templates. Styled with Bootstrap 5, Font Awesome 6, and custom SCSS.

## Install Dependencies

```
npm install
```

## Build

```
npm run build
```

Generated HTML is written to `public/`, which is the deploy directory.

## Development Server

```
npm run serve
```

Starts Eleventy with live reload.

## Project Structure

```
src/                  Eleventy input directory
  *.hbs               Page templates (Handlebars with YAML front matter)
  _includes/          Partials (head, nav, footer, product_cards, etc.)
  _data/              Global data (products, categories, testimonials)
  *.11tydata.js       Computed data files (digitalData per page type)
  style.scss          SCSS source → compiled to public/css/style.css
  products.js         Product catalog
public/               Build output & static assets (deploy target)
  css/                Bootstrap 5, Font Awesome 6, compiled styles
  js/                 Bootstrap bundle, custom.js (vanilla JS)
  images/             Product images, logos, backgrounds
  fonts/              Custom fonts
  webfonts/           Font Awesome webfonts
.eleventy.js          Eleventy configuration
```

## Development Tips

* Edit Handlebars templates in `src/` — run `npm run build` or use `npm run serve` for live reload.
* Product and category pages are generated automatically from `src/products.js` via Eleventy pagination.
* Edit `src/_includes/head.hbs` to modify meta tags or the `digitalData` data layer.
* Edit `src/_data/` files to change product data, categories, or testimonials.
* Edit `public/js/custom.js` for client-side functionality.

## Product Search and Filters

Only the All Products page (`/categories/all.html`) includes search and filters.
It supports case-insensitive search across product names, category names and
colors, combined with category, color and inclusive min/max price filters.
All search terms must match. The Products category directory and individual
category pages remain unchanged.

Results update locally without navigation or a search API. The controls include
a live result count, an empty state and a Clear filters button. Invalid or reversed
price ranges show an error and leave the last valid results unchanged.
Without JavaScript, all product cards and links remain available and the inactive
filter controls stay hidden. Featured products and individual product pages are
unchanged. Filtering hides cards without changing their indices, `digitalData`
or cart mappings.

Run `node --test tests/product-filters.test.js` for the catalog checks. Browser
checks use an installed Chrome/Chromium; set `CHROME_BIN` to its executable if it
is not in a standard location.

## Adobe Front Door baseline

This fork is the uninstrumented origin for the Adobe Front Door demo, which
injects Web SDK and bot detection scripts at the edge. The site deliberately
ships no Adobe Tags/Web SDK, consent popup, ThumbmarkJS fingerprinting, mouse
tracking or other tracking scripts, so any such script seen in a page served
through Front Door was injected by it. `window.digitalData` remains as a passive
page/product data layer; the cart reads its products and an injected Web SDK
can map it.

## Newsletter subscription demo

The homepage and footer link to `/newsletter.html`, `/email-preferences.html`
and `/unsubscribe.html`. Subscribe with an email address, select promotions,
new collections and/or offers, and choose weekly or monthly updates. The
unsubscribe page offers all four reasons (too many emails, irrelevant content,
no longer interested, other), requires a description for other, and links to
preferences or reduced frequency instead of leaving.

This is explicitly a **stateless simulation**: no emails are sent, no choices
are saved, no existing subscription is fetched and no real mailing list is
changed. Forms never store email addresses or reasons in browser storage, URLs
or application logs. Preferences start fresh with monthly frequency; the form
does not claim these are previously saved preferences.
The storefront uses neutral acknowledgements rather than technical demo notices;
these messages do not imply that subscriptions are stored or email is delivered.

Edit `src/newsletter.hbs`, `src/email-preferences.hbs`, `src/unsubscribe.hbs`
and shared partial `src/_includes/newsletter_form.hbs`. Browser behavior is in
`public/js/newsletter.js`. Run `npm run build` to update tracked generated pages.
Forms use the same-origin `POST /api/newsletter` in the Ghostwire backend:

| Action | JSON fields | Confirmation |
|---|---|---|
| `subscribe` | `email`, nonempty distinct `categories`, `frequency` | `201`, `subscribed` |
| `preferences` | `email`, nonempty distinct `categories`, `frequency` | `200`, `preferences_updated` |
| `unsubscribe` | `email`, `reason`, and `otherReason` only for `other` | `200`, `unsubscribed` |

Category values: `promotions`, `new_collections`, `offers`. Frequency values:
`weekly`, `monthly`. Reason values: `too_many_emails`, `irrelevant_content`,
`no_longer_interested`, `other`. Every request includes `action`. Successful
receipts must include `success: true`, `simulated: true` and the matching status.
Field errors use the contact API's `400 VALIDATION_ERROR` envelope. Errors
retain inputs for manual retry; duplicate submissions are blocked while
pending and requests time out after 10 seconds. With JavaScript disabled the
forms remain disabled rather than sending personal details via native navigation.

Deploy the backend's updated API and nginx ConfigMaps and restart the service
before publishing this UI. Eleventy has no backend; local development requires
a same-origin API proxy. No CORS bypass or API fallback is provided.
Run `node --test tests/newsletter.test.js` for focused checks; browser cases
use installed Chrome/Chromium (`CHROME_BIN` overrides the executable).

## Fashion expert consultation

The homepage and product detail pages include **Schedule a Free Call**. It
links to `/fashion-consultation.html`, also available in the shared footer.
The page uses the existing subpage layout and form styling with a native accessible date picker,
named timezone selector, predefined 20-minute slots (09:00 through 16:40), name,
email and consultation reason. Same-day past slots are disabled in the selected
timezone. Labels, keyboard controls, focused field errors and status messages
support browser-agent interaction. No reschedule or cancel workflow is included.

The form submits same-origin JSON to `POST /api/fashion-consultation` using
`name`, `email`, `reason`, `date` (`YYYY-MM-DD`), `time` (`HH:mm`) and `timezone`.
Only a `201` receipt with `success: true`, `status: "request_received"`, a
contact-style `ticketId` and `durationMinutes: 20` produces confirmation.
Availability is not connected to a calendar: the UI explicitly acknowledges a
request, never a guaranteed booking. The confirmation shows a readable preferred
date/time rather than a technical receipt ID. Like the contact backend, this currently
sends no email and persists nothing. No new dependencies are required.

Edit `src/fashion-consultation.hbs`, `src/_includes/fashion_consultation.hbs`,
`src/_includes/fashion_consultation_form.hbs` and
`public/js/fashion-consultation.js`, then rebuild generated pages with
`npm run build`. Run `node --test tests/fashion-consultation.test.js` for browser
coverage. Local preview requires a same-origin proxy for this endpoint; the
Eleventy development server alone does not provide an API or a CORS bypass.

## Contact API

`POST https://www.ghostwireclothing.com/api/contact` accepts JSON with required
`name`, `email`, `inquiryType`, and `message` fields. It runs in the existing
`client-hints-api` container in deployment `git-sync-static-site`, namespace
`ns-team-adc-ghostwire`. The server and contact validator are mounted from
ConfigMap `client-hints-api`; ConfigMap `nginx-config` proxies the route to
port 3000. This backend configuration is managed in Kubernetes, not by Eleventy.
The contact page at `/contact.html` posts JSON to the same-origin `/api/contact`
path, avoiding cross-origin requests between the www and non-www storefronts.
Local development requires a same-origin API proxy; Eleventy does not provide
the backend. `/contact/` redirects to `/contact.html`.
Edit `src/contact.hbs` for the markup and `public/js/contact.js` for its
behavior, then rebuild the generated HTML.

| `inquiryType` | Additional required fields |
|---|---|
| `order_issue` | `orderNumber`; `issueType`: `shipping_delay`, `wrong_item`, or `damaged_item` |
| `product_feedback` | `productName`; `rating`: an integer from 1 to 5 |
| `return_exchange` | `orderNumber`; `returnReason`: `wrong_size`, `damaged_product`, or `changed_mind`; `preferredResolution`: `exchange` or `refund` |
| `collaboration` | `socialHandle`; `collaborationType`: `influencer`, `wholesale`, or `brand_collaboration` |
| `general_inquiry` | None |

All fields except `rating` must be non-empty strings. Email must be a valid
email-shaped address. Fields not belonging to the selected inquiry type,
including unknown fields and irrelevant fields set to empty or null, are rejected.
String limits are 200 characters for name, product name, and social handle;
254 for email; 100 for order number; and 10,000 for message. Request bodies
are limited to 64 KiB.

Valid requests receive HTTP 201:

```json
{
  "success": true,
  "ticketId": "GW-1792600000000-2d20513a-9f8d-451f-82a8-aa479ee796d5",
  "status": "received"
}
```

The ID combines a millisecond timestamp and a random UUID, not a sequential
counter. **This is a validation-only acknowledgement:** submissions and ticket
IDs are not saved, emailed, forwarded, or written to application logs. There is
no ticket lookup or follow-up processing. Normal infrastructure access logs
still record request metadata, but the application does not log contact bodies.

Invalid JSON or field validation failures receive HTTP 400 with
`{"success":false,"error":"VALIDATION_ERROR","fields":{...}}`. Validation is
entirely server-side, independent of any future form. Non-POST requests receive
405, unsupported content types 415, and oversized bodies 413.

The form shows common fields for every inquiry and only enables the relevant
conditional fields. Changing inquiry types clears fields that no longer apply.
It validates required values, email format, and length limits before sending
JSON, converts ratings to integers, and displays backend field errors inline.
Submission controls are disabled while sending to prevent duplicate requests;
network failures preserve the entered details and allow a manual retry.
Successful submissions clear the form and display the returned reference ID.
No contact values are saved to browser storage. JavaScript is required to submit;
without it, the disabled form cannot accidentally send personal details in a URL.

Run `node --test tests/contact.test.js` for the focused form checks.

```bash
curl -i https://www.ghostwireclothing.com/api/contact \
  -H 'Content-Type: application/json' \
  -d '{"name":"Test User","email":"test@example.com","inquiryType":"return_exchange","orderNumber":"GW-1024","returnReason":"wrong_size","preferredResolution":"exchange","message":"I need a larger size."}'
```