#!/usr/bin/env node
import * as cdk from "aws-cdk-lib";
import { loadConfig, type EnvConfig, type EnvName } from "../lib/config";
import { TodoStack } from "../lib/todo-stack";

const app = new cdk.App();

function parse(v: unknown): Partial<EnvConfig> {
  if (typeof v === "string") return JSON.parse(v) as Partial<EnvConfig>;
  return (v ?? {}) as Partial<EnvConfig>;
}

/** Overrides: "todo" block in cdk.json, then `-c staging='{"webDesiredCount":0}'` on the command line. */
function overridesFor(env: EnvName): Partial<EnvConfig> {
  const shared = (app.node.tryGetContext("todo") ?? {}) as Record<string, unknown>;
  return { ...parse(shared[env]), ...parse(app.node.tryGetContext(env)) };
}

for (const [envName, stackId] of [
  ["staging", "TodoStaging"],
  ["production", "TodoProduction"],
] as const) {
  const cfg = loadConfig(envName, overridesFor(envName));
  const stack = new TodoStack(app, stackId, cfg, { env: { account: cfg.account, region: cfg.region } });
  cdk.Tags.of(stack).add("project", "todo-web-app");
  cdk.Tags.of(stack).add("environment", envName);
}
