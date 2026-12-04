import { contact } from "@/content/site";

import type { EnquiryValues } from "./enquiry";
import { enquiryFields, enquirySubject } from "./enquiry-relay";

/**
 * THE INTEGRATION POINT.
 *
 * Where a submitted enquiry actually goes. Nothing else in the form, the
 * validation or the API route cares how that happens.
 *
 * Three routes, in order of precedence. The last needs no configuration at
 * all, so the form works on a fresh deploy:
 *
 *   RESEND_API_KEY        Best quality. Mail is sent from the company's own
 *                         verified domain, so it is not relayed by anyone and
 *                         will not be filtered. Needs an account and DNS.
 *
 *   CONTACT_WEBHOOK_URL   POSTs the enquiry as JSON. Zapier, Make, n8n, a
 *                         Slack workflow, a Google Apps Script endpoint.
 *
 *   FormSubmit           The default, and the reason this works out of the
 *                         box: a free relay that needs no account, no key and
 *                         no DNS. It is sent from the visitor's browser, not
 *                         from here, because the relay turns away requests
 *                         from hosting-provider addresses: see
 *                         enquiry-relay.ts. This file only says "relay it".
 *
 * The trade-off of the default is worth stating plainly: enquiries, including
 * any attached brief, pass through a third party's servers. That is normal for
 * a contact form and fine for new-business enquiries, but it is a reason to
 * move to Resend once there is a moment to set it up.
 *
 * Whatever the route, this never reports a success that did not happen. A
 * contact form that silently swallows enquiries is worse than no form at all.
 */

export type DeliveryResult =
  | { status: "delivered" }
  /** Nothing is configured here: the browser should relay to this address. */
  | { status: "relay"; to: string }
  | { status: "notConfigured" }
  | { status: "failed"; reason: string };

/** Where enquiries land. */
const recipient = () => process.env.ENQUIRY_TO?.trim() || contact.email;

/**
 * The envelope sender.
 *
 * Must be on a domain verified with Resend, which is why it is not simply the
 * visitor's own address: sending as them would fail SPF and land the whole
 * thing in spam. Their address goes in reply-to instead.
 */
const sender = () =>
  process.env.ENQUIRY_FROM?.trim() ||
  `SageView Website <enquiries@sageviewproduction.com>`;

export async function deliverEnquiry(
  enquiry: EnquiryValues,
): Promise<DeliveryResult> {
  const resendKey = process.env.RESEND_API_KEY?.trim();
  if (resendKey) return sendEmail(enquiry, resendKey);

  const webhookUrl = process.env.CONTACT_WEBHOOK_URL?.trim();
  if (webhookUrl) return postWebhook(enquiry, webhookUrl);

  const to = relayRecipient();
  return to ? { status: "relay", to } : { status: "notConfigured" };
}

/**
 * The address the browser may relay to, or null when the relay is disabled.
 *
 * Set ENQUIRY_RELAY=off to disable it and have the form tell visitors to
 * email directly instead.
 */
export function relayRecipient(): string | null {
  return process.env.ENQUIRY_RELAY?.trim() === "off" ? null : recipient();
}

/* ------------------------------------------------------------------ email */

async function sendEmail(
  enquiry: EnquiryValues,
  apiKey: string,
): Promise<DeliveryResult> {
  const subject = enquirySubject(enquiry);

  const payload: Record<string, unknown> = {
    from: sender(),
    to: [recipient()],
    // So hitting reply in the inbox answers the person who wrote in.
    reply_to: enquiry.email,
    subject,
    text: asText(enquiry),
    html: asHtml(enquiry),
  };

  if (enquiry.brief) {
    payload.attachments = [
      { filename: enquiry.brief.name, content: enquiry.brief.data },
    ];
  }

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      // Resend explains refusals in the body, and the reason is usually
      // actionable: an unverified domain, a bad key. Worth surfacing to the
      // server log rather than reporting a bare status code.
      const detail = await response.text().catch(() => "");
      return {
        status: "failed",
        reason: `Email provider responded with ${response.status}${
          detail ? `: ${detail.slice(0, 300)}` : ""
        }`,
      };
    }

    return { status: "delivered" };
  } catch (error) {
    return {
      status: "failed",
      reason: error instanceof Error ? error.message : "Unknown delivery error",
    };
  }
}

function asText(enquiry: EnquiryValues): string {
  const body = enquiryFields(enquiry)
    .map(([label, value]) => `${label}\n${value}`)
    .join("\n\n");
  return `New project enquiry from the SageView website\n\n${body}\n`;
}

/** Minimal inline-styled HTML: mail clients strip stylesheets. */
function asHtml(enquiry: EnquiryValues): string {
  const rows = enquiryFields(enquiry)
    .map(
      ([label, value]) => `
      <tr>
        <td style="padding:10px 16px 10px 0;vertical-align:top;white-space:nowrap;
                   font:600 11px/1.4 -apple-system,Segoe UI,Roboto,sans-serif;
                   letter-spacing:.08em;text-transform:uppercase;color:#8a8a84;">
          ${escapeHtml(label)}
        </td>
        <td style="padding:10px 0;vertical-align:top;
                   font:400 15px/1.6 -apple-system,Segoe UI,Roboto,sans-serif;color:#101010;">
          ${escapeHtml(value).replace(/\n/g, "<br>")}
        </td>
      </tr>`,
    )
    .join("");

  return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f1efea;">
  <table role="presentation" cellpadding="0" cellspacing="0"
         style="max-width:640px;margin:0 auto;background:#fff;padding:28px 32px;">
    <tr><td style="padding-bottom:8px;
                   font:600 11px/1.4 -apple-system,Segoe UI,Roboto,sans-serif;
                   letter-spacing:.12em;text-transform:uppercase;color:#a8801f;">
      New project enquiry
    </td></tr>
    <tr><td style="padding-bottom:20px;border-bottom:1px solid #e6e3dc;
                   font:600 22px/1.3 -apple-system,Segoe UI,Roboto,sans-serif;color:#101010;">
      ${escapeHtml(enquiry.fullName)}${
        enquiry.organization ? ` &middot; ${escapeHtml(enquiry.organization)}` : ""
      }
    </td></tr>
    <tr><td style="padding-top:8px;">
      <table role="presentation" cellpadding="0" cellspacing="0" width="100%">${rows}</table>
    </td></tr>
    <tr><td style="padding-top:22px;border-top:1px solid #e6e3dc;
                   font:400 12px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#8a8a84;">
      Sent from the enquiry form at sageviewproduction.com. Reply to this
      message to answer ${escapeHtml(enquiry.fullName)} directly.
    </td></tr>
  </table>
</body></html>`;
}

/** Enquiry text is untrusted input and is being put into markup. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/* ---------------------------------------------------------------- webhook */

async function postWebhook(
  enquiry: EnquiryValues,
  webhookUrl: string,
): Promise<DeliveryResult> {
  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: "sageview-website",
        receivedAt: new Date().toISOString(),
        enquiry: {
          fullName: enquiry.fullName,
          organization: enquiry.organization,
          email: enquiry.email,
          phone: enquiry.phone,
          projectType: enquiry.projectType,
          projectDescription: enquiry.projectDescription,
          timeline: enquiry.timeline,
          budget: enquiry.budget,
          message: enquiry.message,
          brief: enquiry.brief
            ? {
                name: enquiry.brief.name,
                type: enquiry.brief.type,
                size: enquiry.brief.size,
                data: enquiry.brief.data,
              }
            : null,
        },
      }),
      // Do not let a hanging webhook hold the request open indefinitely.
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      return {
        status: "failed",
        reason: `Webhook responded with ${response.status}`,
      };
    }

    return { status: "delivered" };
  } catch (error) {
    return {
      status: "failed",
      reason: error instanceof Error ? error.message : "Unknown delivery error",
    };
  }
}
