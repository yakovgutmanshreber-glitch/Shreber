import { handler, ApiError } from "@/lib/api";
import { sendMail, MailConfigError } from "@/lib/mail";
import { z } from "zod";

const schema = z.object({
  to: z.string().trim().email("כתובת מייל לא תקינה").optional().or(z.literal("")),
  subject: z.string().trim().min(1, "נושא חובה").max(200),
  html: z.string().min(1).max(500_000),
});

// POST /api/special-donations/email — mail the participants list of a category
// (built by the page, same content as the print view) from the operator's mailbox.
export const POST = handler(async (req) => {
  const { to, subject, html } = schema.parse(await req.json());
  try {
    await sendMail({
      to: to || undefined, // empty → the operator's own address
      subject,
      html,
      text: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
      kind: "email",
    });
  } catch (e) {
    if (e instanceof MailConfigError) throw new ApiError(e.message, 400);
    throw e;
  }
  return { ok: true };
});
