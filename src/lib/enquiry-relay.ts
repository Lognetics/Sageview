import type { EnquiryValues } from "./enquiry";

/**
 * FormSubmit, sent from the visitor's browser.
 *
 * This file is imported by the form component, so it must stay free of
 * anything server-only: no environment variables, no Node APIs.
 *
 * Why the browser rather than the API route: the relay sits behind bot
 * protection that turns away requests from hosting-provider addresses. The
 * same request that is delivered from a laptop is refused from the deployed
 * site's server, which is exactly how this failed in production while passing
 * every local test. A visitor's browser is the caller the relay was built
 * for, and it carries a real origin of its own.
 *
 * The API route still sees every enquiry first. It rejects bots and
 * re-validates, and only then tells the browser to relay, so this path is
 * never a way around the server's checks for an honest client.
 */

export type RelayResult = { ok: true } | { ok: false; reason: string };

export function enquirySubject(enquiry: EnquiryValues): string {
  return `New enquiry: ${enquiry.fullName}${
    enquiry.projectType ? ` (${enquiry.projectType})` : ""
  }`;
}

/** Fields in a fixed order, so every enquiry reads the same way in the inbox. */
export function enquiryFields(enquiry: EnquiryValues): [string, string][] {
  return [
    ["Name", enquiry.fullName],
    ["Organisation", enquiry.organization],
    ["Email", enquiry.email],
    ["Phone", enquiry.phone],
    ["Project type", enquiry.projectType],
    ["Timeline", enquiry.timeline],
    ["Budget", enquiry.budget],
    ["Description", enquiry.projectDescription],
    ["Anything else", enquiry.message],
    [
      "Brief",
      enquiry.brief
        ? `${enquiry.brief.name} (attached, ${Math.max(1, Math.round(enquiry.brief.size / 1024))}KB)`
        : "",
    ],
  ].filter(([, value]) => value && value.trim().length > 0) as [
    string,
    string,
  ][];
}

/**
 * Sent as multipart rather than JSON so the brief can travel as a real file
 * attachment; the JSON endpoint accepts fields only. Field order here is the
 * order they appear in the email.
 *
 * `_replyto` makes replying from the inbox answer the enquirer. `_captcha` is
 * off because the honeypot in the API route has already rejected bots.
 */
export async function relayFromBrowser(
  enquiry: EnquiryValues,
  to: string,
): Promise<RelayResult> {
  const form = new FormData();

  form.append("_subject", enquirySubject(enquiry));
  form.append("_replyto", enquiry.email);
  form.append("_template", "table");
  form.append("_captcha", "false");

  for (const [label, value] of enquiryFields(enquiry)) {
    form.append(label, value);
  }

  if (enquiry.brief) {
    const binary = atob(enquiry.brief.data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    form.append(
      "attachment",
      new Blob([bytes], {
        type: enquiry.brief.type || "application/octet-stream",
      }),
      enquiry.brief.name,
    );
  }

  try {
    const response = await fetch(
      `https://formsubmit.co/ajax/${encodeURIComponent(to)}`,
      {
        method: "POST",
        body: form,
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
      },
    );

    const body: unknown = await response.json().catch(() => null);
    const result = (body ?? {}) as {
      success?: string | boolean;
      message?: string;
    };

    if (response.ok && (result.success === true || result.success === "true")) {
      return { ok: true };
    }

    return {
      ok: false,
      reason: result.message ?? `Relay responded with ${response.status}.`,
    };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "Unknown relay error",
    };
  }
}
