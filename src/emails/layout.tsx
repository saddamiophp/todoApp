import { Body, Container, Head, Hr, Html, Preview, Section, Text } from "@react-email/components";
import type { ReactNode } from "react";

/** Product name shown in emails (SRD O5). Override with PRODUCT_NAME. */
export const DEFAULT_PRODUCT_NAME = "Todo";

const main = { backgroundColor: "#f4f4f5", fontFamily: "Arial, Helvetica, sans-serif", margin: 0 };
const container = {
  backgroundColor: "#ffffff",
  margin: "24px auto",
  padding: "24px",
  maxWidth: "520px",
  borderRadius: "8px",
};
const footer = { color: "#71717a", fontSize: "12px", lineHeight: "18px" };

/** Plain branded shell: no images, no tracking pixels. */
export function Layout({
  productName,
  preview,
  children,
}: {
  productName: string;
  preview: string;
  children: ReactNode;
}) {
  return (
    <Html lang="en">
      <Head />
      <Preview>{preview}</Preview>
      <Body style={main}>
        <Container style={container}>
          <Text style={{ fontSize: "20px", fontWeight: 700, margin: "0 0 16px" }}>
            {productName}
          </Text>
          <Section>{children}</Section>
          <Hr />
          <Text style={footer}>
            You are receiving this email because of activity on your {productName} account.
          </Text>
        </Container>
      </Body>
    </Html>
  );
}
