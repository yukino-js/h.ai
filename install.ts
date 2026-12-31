#!/usr/bin/env node

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

interface Repository {
  name: string;
  url: string;
  branch?: string;
}

const TARGET_DIR = path.join(os.homedir(), "Downloads");
const dryRun = process.argv.includes("--dry-run");

const repositories: Repository[] = [
  { name: "a2ui", url: "git@github.com:a2ui-project/a2ui.git" },
  { name: "ext-app", url: "git@github.com:modelcontextprotocol/ext-apps.git" },
  {
    name: "claude-code",
    url: "git@github.com:claude-code-best/claude-code.git",
  },
  { name: "langchainjs", url: "git@github.com:langchain-ai/langchainjs.git" },
  { name: "langgraphjs", url: "git@github.com:langchain-ai/langgraphjs.git" },
  { name: "pi", url: "git@github.com:earendil-works/pi.git" },
  {
    name: "node-pool",
    url: "git@github.com:coopernurse/node-pool.git",
    branch: "master",
  },
];

const DEFAULT_BRANCH = "main";

const nameWidth = Math.max(...repositories.map((repo) => repo.name.length));

function tag(name: string): string {
  return `[${name}]`.padEnd(nameWidth + 2);
}

function run(name: string, argv: string[], cwd: string): Promise<void> {
  const [command, ...args] = argv;
  const label = tag(name);
  console.log(`${label} $ ${argv.join(" ")}`);
  if (dryRun) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });

    for (const stream of [child.stdout, child.stderr]) {
      if (!stream) continue;
      stream.setEncoding("utf8");
      let rest = "";
      stream.on("data", (chunk: string) => {
        const lines = (rest + chunk).split("\n");
        rest = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim()) console.log(`${label} ${line}`);
        }
      });
      stream.on("end", () => {
        if (rest.trim()) console.log(`${label} ${rest}`);
      });
    }

    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with code ${code}`));
    });
  });
}

async function provision(repo: Repository): Promise<void> {
  const dir = path.join(TARGET_DIR, repo.name);
  const branch = repo.branch ?? DEFAULT_BRANCH;

  if (existsSync(path.join(dir, ".git"))) {
    await run(
      repo.name,
      ["git", "pull", "--depth=1", "--ff-only", "origin", branch],
      dir,
    );
    return;
  }

  await run(
    repo.name,
    [
      "git",
      "clone",
      "--depth=1",
      "--single-branch",
      "--branch",
      branch,
      repo.url,
      repo.name,
    ],
    TARGET_DIR,
  );
}

async function main(): Promise<void> {
  console.log(
    `${dryRun ? "Dry run: provisioning" : "Provisioning"} ${repositories.length} repositories in ${TARGET_DIR}`,
  );

  const settled = await Promise.allSettled(repositories.map(provision));
  const failures = settled
    .map((result, index) => ({ result, repo: repositories[index] }))
    .filter(
      (entry): entry is { result: PromiseRejectedResult; repo: Repository } =>
        entry.result.status === "rejected",
    );

  if (failures.length === 0) {
    console.log(`${repositories.length} repositories ready`);
    return;
  }

  for (const { result, repo } of failures) {
    const reason: unknown = result.reason;
    const message = reason instanceof Error ? reason.message : String(reason);
    console.error(`${tag(repo.name)} failed: ${message}`);
  }
  console.error(
    `${failures.length} of ${repositories.length} repositories failed`,
  );
  process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
