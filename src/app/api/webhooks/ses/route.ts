import { getDb } from "@/db";
import { getConfig } from "@/lib/config";
import { handleSesWebhook } from "@/modules/notifications/webhook";

export const dynamic = "force-dynamic";

/** SNS -> SES bounce/complaint feedback. Every message is signature-verified. */
export async function POST(request: Request) {
  const body = await request.text();
  if (body.length > 256 * 1024) return new Response(null, { status: 413 });
  const status = await handleSesWebhook(body, {
    db: getDb(),
    allowedTopicArn: getConfig().SES_SNS_TOPIC_ARN,
  });
  return new Response(null, { status });
}
