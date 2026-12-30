#!/usr/bin/env bash
# Roll one image tag out to ECS: migrate (one-off task) -> web -> worker (REQ-069 release stage, REQ-068).
#
# Inputs (env): AWS_REGION ECR_REPOSITORY (repository URI) IMAGE_TAG ECS_CLUSTER WEB_SERVICE WORKER_SERVICE
#               MIGRATE_FAMILY PRIVATE_SUBNETS (comma list) APP_SECURITY_GROUP  [RUN_MIGRATIONS=true]
# Credentials come from the GitHub OIDC role set up by aws-actions/configure-aws-credentials.
# Requires: aws CLI v2, jq.
set -euo pipefail
: "${AWS_REGION:?}" "${ECR_REPOSITORY:?}" "${IMAGE_TAG:?}" "${ECS_CLUSTER:?}" "${WEB_SERVICE:?}" "${WORKER_SERVICE:?}"
IMAGE="${ECR_REPOSITORY}:${IMAGE_TAG}"

# Register a copy of a task definition (family or ARN) with every container pointing at $IMAGE.
register_with_image() {
  aws ecs describe-task-definition --task-definition "$1" --query taskDefinition --output json \
    | jq --arg img "$IMAGE" '
        .containerDefinitions |= map(.image = $img)
        | del(.taskDefinitionArn, .revision, .status, .requiresAttributes, .compatibilities, .registeredAt, .registeredBy)' \
    > /tmp/taskdef.json
  aws ecs register-task-definition --cli-input-json file:///tmp/taskdef.json --query 'taskDefinition.taskDefinitionArn' --output text
}

service_taskdef() {
  aws ecs describe-services --cluster "$ECS_CLUSTER" --services "$1" --query 'services[0].taskDefinition' --output text
}

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  echo "::group::Migrations (one-off ECS task)"
  MIG_TD=$(register_with_image "$MIGRATE_FAMILY")
  TASK_ARN=$(aws ecs run-task --cluster "$ECS_CLUSTER" --launch-type FARGATE --task-definition "$MIG_TD" \
    --network-configuration "awsvpcConfiguration={subnets=[${PRIVATE_SUBNETS}],securityGroups=[${APP_SECURITY_GROUP}],assignPublicIp=DISABLED}" \
    --query 'tasks[0].taskArn' --output text)
  [ -n "$TASK_ARN" ] && [ "$TASK_ARN" != "None" ] || { echo "run-task did not start a task"; exit 1; }
  echo "Migration task: $TASK_ARN"
  aws ecs wait tasks-stopped --cluster "$ECS_CLUSTER" --tasks "$TASK_ARN"
  EXIT_CODE=$(aws ecs describe-tasks --cluster "$ECS_CLUSTER" --tasks "$TASK_ARN" --query 'tasks[0].containers[0].exitCode' --output text)
  echo "Migration exit code: $EXIT_CODE"
  [ "$EXIT_CODE" = "0" ] || { echo "::error::Migration failed (see the MigrationLogGroup CloudWatch log group)"; exit 1; }
  echo "::endgroup::"
fi

echo "::group::Rolling deploy of ${IMAGE}"
WEB_TD=$(register_with_image "$(service_taskdef "$WEB_SERVICE")")
WORKER_TD=$(register_with_image "$(service_taskdef "$WORKER_SERVICE")")
# Rolling update (min healthy 100%, circuit breaker with rollback are set on the services by CDK).
aws ecs update-service --cluster "$ECS_CLUSTER" --service "$WEB_SERVICE" --task-definition "$WEB_TD" --query 'service.serviceName' --output text
aws ecs update-service --cluster "$ECS_CLUSTER" --service "$WORKER_SERVICE" --task-definition "$WORKER_TD" --query 'service.serviceName' --output text
aws ecs wait services-stable --cluster "$ECS_CLUSTER" --services "$WEB_SERVICE" "$WORKER_SERVICE"
# services-stable also returns when the circuit breaker rolled back, so verify what is actually running.
for svc in "$WEB_SERVICE" "$WORKER_SERVICE"; do
  RUNNING=$(service_taskdef "$svc")
  EXPECTED=$([ "$svc" = "$WEB_SERVICE" ] && echo "$WEB_TD" || echo "$WORKER_TD")
  [ "$RUNNING" = "$EXPECTED" ] || { echo "::error::$svc is running $RUNNING, not $EXPECTED (deployment rolled back)"; exit 1; }
done
echo "::endgroup::"
echo "Deployed ${IMAGE}"
