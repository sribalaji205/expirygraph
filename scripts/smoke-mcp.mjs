// Checks the built MCP server (packages/mcp-server/dist/bin.js) over real
// stdio with raw JSON-RPC, then runs the agent examples. No network.
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const bin = `${root}packages/mcp-server/dist/bin.js`;
const SECRET_URL = "https://leakbucket.s3.amazonaws.com/o.mp4?X-Amz-Signature=c0ffee1234c0ffee";
let failures = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failures += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? `\n${detail}` : ""}`);
};

/** One stdio session: sends requests in order, collects responses by id. */
async function session(requests) {
  const child = spawn(process.execPath, [bin, "--now", "2026-01-01T09:00:00Z"], { stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => {
    stdout += d;
  });
  child.stderr.on("data", (d) => {
    stderr += d;
  });
  const responses = new Map();
  const wait = (id) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no response for ${id}`)), 10_000);
      const poll = () => {
        for (const line of stdout.split("\n")) {
          if (!line.trim()) continue;
          const msg = JSON.parse(line);
          if (msg.id !== undefined) responses.set(msg.id, msg);
        }
        if (responses.has(id)) {
          clearTimeout(timer);
          resolve(responses.get(id));
        } else setTimeout(poll, 20);
      };
      poll();
    });
  const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
  send({
    jsonrpc: "2.0",
    id: 0,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } },
  });
  await wait(0);
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  for (const [i, r] of requests.entries()) {
    send({ jsonrpc: "2.0", id: i + 1, method: r.method, params: r.params });
    await wait(i + 1);
  }
  child.stdin.end();
  const code = await new Promise((resolve) => child.on("close", resolve));
  return { responses, stdout, stderr, code };
}

const call = (name, args) => ({ method: "tools/call", params: { name, arguments: args } });
const s = await session([
  { method: "tools/list", params: {} },
  call("register_resource", { id: "signing-credential", type: "aws-sts", ttl: "30m" }),
  call("register_resource", {
    id: "input-video",
    type: "s3-presigned-url",
    ttl: "60m",
    dependencies: [{ id: "signing-credential", relation: "BOUNDED_BY" }],
  }),
  call("validate_workflow", {
    workflow: {
      id: "video-processing",
      operations: [
        { id: "queue-wait", maxDuration: "25m" },
        { id: "preprocess", dependsOn: ["queue-wait"], maxDuration: "15m" },
        {
          id: "download",
          dependsOn: ["preprocess"],
          requiredResources: [{ id: "input-video", semantics: "START_ONLY" }],
        },
      ],
    },
  }),
  call("register_resource", { id: "leak", type: "url", ttl: "1m", metadata: { source: SECRET_URL } }),
  call("list_resources", {}),
]);
const r = (id) => s.responses.get(id)?.result;
check("stdio: initialize and list nine tools", r(1)?.tools?.length === 9);
const v = r(4)?.structuredContent;
check(
  "stdio: spec §10 workflow -> VIOLATION EG003, deficit 10m",
  v?.verdict === "VIOLATION" && v?.findings?.[0]?.ruleId === "EG003" && v?.deficitMs === 600_000,
  JSON.stringify(v),
);
check(
  "stdio: signed URL refused with SECRET_REFUSED",
  r(5)?.isError === true && r(5)?.structuredContent?.error?.code === "SECRET_REFUSED",
);
check("stdio: refused resource not stored", r(6)?.structuredContent?.count === 2);
check("stdio: secret never echoed on stdout", !s.stdout.includes("c0ffee1234") && !s.stdout.includes("leakbucket"));
const stderrLines = s.stderr.split("\n").filter(Boolean);
check(
  "stdio: stderr has diagnostics only, no request data",
  stderrLines.every((l) => l.startsWith("expirygraph-mcp:")) &&
    !/c0ffee|leakbucket|input-video|signing-credential/.test(s.stderr),
  s.stderr,
);
check("stdio: exits 0 when stdin closes", s.code === 0);

// Oversized message: the transport refuses it instead of buffering without bound.
{
  const child = spawn(process.execPath, [bin], { stdio: ["pipe", "pipe", "pipe"] });
  let err = "";
  child.stderr.on("data", (d) => {
    err += d;
  });
  child.stdin.write(`${"x".repeat(1024 * 1024 + 10)}`);
  child.stdin.end();
  const code = await new Promise((resolve) => child.on("close", resolve));
  check(
    "stdio: oversized message is refused (transport error logged by class only, nothing echoed)",
    /transport error \(Error\)/.test(err) && !err.includes("xxxx") && code === 0,
    err,
  );
}

// `expirygraph mcp` serves the same tools through the CLI (lazy import).
{
  const msgs = [
    {
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } },
    },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
  ];
  const run = spawnSync(process.execPath, [`${root}packages/cli/dist/bin.js`, "mcp", "--now", "2026-01-01T00:00:00Z"], {
    input: `${msgs.map((m) => JSON.stringify(m)).join("\n")}\n`,
    encoding: "utf8",
    timeout: 10_000,
  });
  const tools = run.stdout
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .find((m) => m.id === 1)?.result?.tools?.length;
  check("cli: expirygraph mcp serves the nine tools and exits 0", run.status === 0 && tools === 9, run.stderr);
}

for (const example of ["a-expiring-resource", "b-checkpoint-resume", "c-human-approval", "d-multi-agent"]) {
  const run = spawnSync(process.execPath, [`examples/agents/${example}.ts`], {
    cwd: root,
    encoding: "utf8",
    timeout: 30_000,
  });
  const out = `${run.stdout}\n${run.stderr}`;
  const order =
    out.indexOf("verdict VIOLATION") >= 0 && out.indexOf("after revalidation VALID") > out.indexOf("verdict VIOLATION");
  check(`example ${example}: VIOLATION -> refresh -> VALID, exit 0`, run.status === 0 && order, out);
  check(
    `example ${example}: no secrets or URLs in output`,
    !/eyJ[A-Za-z0-9_-]{10,}\.|X-Amz-Signature|https?:\/\//.test(out),
    out,
  );
}
process.exit(failures === 0 ? 0 : 1);
