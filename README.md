# Medbot Documentation

## Introduction
Repository for [Medbot](https://www.medbot.me) application's documentation.

## Getting Started

Install pnpm modules
`pnpm i`

Run next app
`pnpm dev`

## Deployment

[docs.medbot.me](https://docs.medbot.me) is deployed to AWS (Lambda, S3 and CloudFront, through OpenNext) on every push to `main`: `.github/workflows/deploy-dispatch.yml` starts the **Deploy docs** workflow in [Medbot-Deploy](https://github.com/Medbot-me/Medbot-Deploy), which builds this commit with `pnpm opennext:build` and applies it. There is no staging site. Until the DNS cutover (Medbot-Deploy `docs/runbooks/cutover-from-vercel.md`, "Docs"), Vercel still serves docs.medbot.me and the AWS copy answers on its CloudFront address. To roll back, run **Deploy docs** there with an older commit.

To check that a change builds the way the deploy builds it: `pnpm opennext:build` (output in `.open-next/`).
