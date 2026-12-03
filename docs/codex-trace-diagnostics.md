# Temporary Codex trace diagnostics

Authenticated `PATCH /api/cli/workspaces/:workspaceId` accepts only
`{"codexTrace":{"port":4318,"expiresAt":"<ISO time within two hours>"}}`.
Clear with `{"codexTrace":null}`. GET returns the existing workspace setting.
This applies to **future** Codex launches, including village initial argv launches;
it does not modify or restart a running CLI. An expired configuration rejects a
new launch rather than silently running an unmeasured diagnostic. Clear it at cleanup.
Normal unconfigured workspaces have no additional flags.

Use only explicitly authorized test workspaces and a loopback collector. Start and
validate the collector before starting a model. Exporter failures are asynchronous:
this setting alone does not prove collection. The operator must verify received
session/turn trace IDs. CLI 0.163.0 was fixture-tested; other versions require validation.

Only official trace export is enabled. Logs and metrics export are disabled, prompt,
response and guardian logging are disabled, tool previews are zero. In 0.163.0 trace
metadata omits tool arguments/output while ordinary logs include arguments even with
zero preview length. Do not enable the log exporter for this procedure.

The collector must allowlist time/correlation/status fields before persistence and
must not retain headers, payloads, raw free-form errors or resource/account attributes.
A trace may be delivered only when its span ends; lack of export is not evidence of
no request. HTTP span duration ends at response headers, not final model completion.
Use sampling/receiving spans and turn TTFT separately. Server queue/inference internals
are not independently observed. This configuration is not execution authorization,
a new business state source, or a permanent monitoring service.
