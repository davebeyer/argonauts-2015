# Print Ordering

> **Status: Phase 1 implemented** — print detection and placeholder UI are live.
> Phase 2 (Stripe payment + Prodigi fulfillment) is planned but not yet implemented.

---

## Overview

Dave's Gaze supports ordering fine art prints of selected photographs, fulfilled by a professional print lab with direct shipping to the customer. The photographer's only action to make a photo available for printing is to export a full-resolution copy to a `_print` subfolder — no per-photo configuration on the website is needed.

---

## Making a Photo Available for Printing

1. In Lightroom, select the photo(s) you want to offer as prints
2. Export to the same folder as the original, with subfolder **`_print`**
3. Use the recommended `_print` export settings (see [Workflow.md](Workflow.md))
4. Run the EXIF scan — Dave's Gaze detects the `_print` file and stores its URL in the database
5. A printer icon appears on that photo's card in gallery and library grid views

The companion JPEG technique for videos (see Workflow.md) also works for print detection — a `_print` version of the companion JPEG will make the video print-available.

---

## Current Behaviour (Phase 1)

When a visitor clicks the print icon on a photo, they are taken to `/print?url=...` which shows:

- The photo
- Title and caption (if set)
- A "Prints Coming Soon" message with a link to `/contact` for enquiries

This gives photographers time to establish their print catalog before full e-commerce is live, while signalling to visitors that prints are planned.

---

## Planned: Full Print Ordering (Phase 2)

The intended architecture when ready to go live:

**Print lab: [Prodigi](https://www.prodigi.com)**
- Professional fine art printing and fulfillment
- Wide format options: fine art paper, canvas, framed, metal
- White-label shipping (your branding, not Prodigi's)
- REST API for programmatic order creation
- Billed to your Prodigi account per order

**Payment: [Stripe](https://stripe.com)**
- Handles customer card payments
- No PCI compliance burden — Stripe handles card data entirely
- Simple server-side integration (a few lines of Node.js)

**Flow when implemented:**
1. Visitor clicks print icon → Dave's Gaze print order page
2. Page shows the photo with available size/paper options and prices
3. Visitor selects options and enters shipping details
4. Stripe handles payment from the visitor to you
5. Dave's Gaze calls Prodigi API: image URL + product SKU + shipping address
6. Prodigi prints and ships directly to the visitor
7. Prodigi bills your account for the print cost

**One-time setup required (done once, applies to all photos):**
- Prodigi account with payment method on file
- `config/print-products.json` listing available sizes/papers with prices
- Stripe account and API keys in `.env`
- No per-photo configuration — any photo with a `_print` file is automatically available in all configured sizes

---

## Why Prodigi

- Oriented toward photographers and fine art prints (vs general merchandise)
- Archival-quality papers and inks
- API supports passing an image URL directly — no pre-uploading or product catalog setup per photo
- Competitive pricing with reasonable margins
- Ships internationally

---

## Notes on Pricing

Prodigi charges you (the photographer) for printing and shipping. You charge the visitor via Stripe. Your margin is the difference. Prodigi's pricing calculator is at [prodigi.com/print-on-demand](https://www.prodigi.com/print-on-demand/).
