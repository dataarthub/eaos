---
"@alneas/eaos-cli": minor
---

Allow Kamal deployments to run the API only on the configured worker. Set `deployment.kamal.worker.only` to `true` with `deployment.target` set to `kamal`. The generated edge config manages ingress and identity accessories, while application deployment and update commands target the worker. The worker uses the backend image and service name unless separate worker values are specified. Existing layouts keep their current behavior. For an existing deployment, review and retire the old edge API separately before operating it as a single-worker deployment.
