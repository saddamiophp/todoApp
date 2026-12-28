import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import type { EmailMessage, EmailSender } from "./sender";

/** Production transport: Amazon SES v2. Credentials come from the task role. */
export class SesEmailSender implements EmailSender {
  private readonly client: SESv2Client;

  constructor(private readonly opts: { region: string; from: string; client?: SESv2Client }) {
    this.client = opts.client ?? new SESv2Client({ region: opts.region });
  }

  async send(m: EmailMessage): Promise<void> {
    await this.client.send(
      new SendEmailCommand({
        FromEmailAddress: this.opts.from,
        Destination: { ToAddresses: [m.to] },
        Content: {
          Simple: {
            Subject: { Data: m.subject, Charset: "UTF-8" },
            Body: {
              Html: { Data: m.html, Charset: "UTF-8" },
              Text: { Data: m.text, Charset: "UTF-8" },
            },
          },
        },
      }),
    );
  }
}
