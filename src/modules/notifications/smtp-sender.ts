import nodemailer, { type Transporter } from "nodemailer";
import type { EmailMessage, EmailSender } from "./sender";

/** Local development transport (MailHog on localhost:1025). */
export class SmtpEmailSender implements EmailSender {
  private readonly transport: Transporter;

  constructor(private readonly opts: { host: string; port: number; from: string }) {
    this.transport = nodemailer.createTransport({
      host: opts.host,
      port: opts.port,
      secure: false,
      ignoreTLS: true,
    });
  }

  async send(m: EmailMessage): Promise<void> {
    await this.transport.sendMail({
      from: this.opts.from,
      to: m.to,
      subject: m.subject,
      html: m.html,
      text: m.text,
    });
  }
}
