---
"@alneas/eaos-cli": minor
---

Generate worker API ingress only for an explicitly configured split deployment. Set `network.workerApi` in `infra.json`, or pass `workerApi` to the OCI resource factory, with the edge IPv4 address and worker API port. The generated rule grants that edge host a single TCP port. Existing stacks using an implicit TCP 3000 rule should set the worker binding before upgrading and review their preview. Explicit legacy `workerApiSource` declarations continue to render their existing rule.
