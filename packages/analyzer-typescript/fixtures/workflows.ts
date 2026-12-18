// Synthetic fixture: SQS delay, Temporal activity timeouts, a Step Functions task.
import { SendMessageCommand } from "@aws-sdk/client-sqs";
import { proxyActivities } from "@temporalio/workflow";

export const delayed = new SendMessageCommand({ QueueUrl: "queue-url", MessageBody: "{}", DelaySeconds: 120 });

export const activities = proxyActivities({ startToCloseTimeout: "5 minutes" });
export const unbounded = proxyActivities({ retry: { maximumAttempts: 3 } });

export const definition = {
  StartAt: "Transcode",
  States: {
    Transcode: { Type: "Task", Resource: "arn:example", TimeoutSeconds: 900, End: true },
    Wait: { Type: "Wait", Seconds: 10 },
  },
};
