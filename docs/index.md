---
layout: home
title: ExpiryGraph documentation
hero:
  name: ExpiryGraph
  text: Catch expired resources before your workflow needs them.
  tagline: Detect expired resources, incompatible lifetimes and unsafe execution windows across distributed systems and AI agent workflows, deterministically and locally.
  actions:
    - theme: brand
      text: Get started
      link: /getting-started
    - theme: alt
      text: Rule reference
      link: /rules
    - theme: alt
      text: Source on GitHub
      link: https://github.com/sribalaji205/expirygraph
features:
  - title: Core engine
    details: Effective expiry through dependencies, sequential, parallel and conditional timing, four consumption modes, VALID / VIOLATION / UNKNOWN.
    link: /architecture
  - title: Command-line tool
    details: Check YAML or JSON configurations before deployment, with exit codes for CI and JSON or Mermaid output.
    link: /cli
  - title: Runtime SDK and adapters
    details: Validate live operations and read lifetimes from presigned URLs, AWS credentials, JWTs and Redis TTLs without keeping the secret.
    link: /sdk
  - title: MCP server for AI agents
    details: Nine local stdio tools that let an agent check a resource before it acts or resumes a checkpoint.
    link: /mcp
  - title: TypeScript source analyzer
    details: Find lifetimes in source for eight documented patterns; dynamic values are reported as UNKNOWN, never guessed.
    link: /analyzer
---

ExpiryGraph is pre-release: every package is built from source, and the npm
release is pending the maintainer's approval. The project website is at
[sribalaji205.github.io/expirygraph](https://sribalaji205.github.io/expirygraph/).
