import { Html, Body, Heading, Text, Link } from "@react-email/components";

export function WelcomeEmail({ verifyUrl }: { verifyUrl: string }) {
  return (
    <Html lang="en">
      <Body>
        <Heading>Welcome to Todo Web App</Heading>
        <Text>
          Please <Link href={verifyUrl}>verify your email</Link>.
        </Text>
      </Body>
    </Html>
  );
}
