# Managed Project workspaces (v1)

Authenticated CLI/API, Linux Codex and Claude (including version-1 Claude model/effort profiles). Existing unbound workspaces keep their dedicated launch behavior. Managed layout reconciliation never resurrects missing sessions or adopts orphan sessions; manual runtime restart is refused in favor of a generation exchange. A managed workspace cannot use the legacy initial-launch ownership path.

`purplemux project-workspace identity` returns `{version:1,endpointId,providers:["codex","claude"],launchProfiles:["claude"]}`. The stable identity belongs to this PurpleMux user's state directory, not a hostname or URL.

`purplemux project-workspace get '{"villageId":"...","projectId":"..."}'` is read-only. Other actions use POST `/api/cli/project-workspaces` with an `action` field (CLI supplies this field):

* `create`: villageId, projectId, operationId, name, absolute cwd. Saves intent before creation. A repeated operation returns its existing state without creating again. Unknown stays unknown.
* `prepare`: villageId, projectId, slotId, agentId, generation, provider=`codex` or `claude`, optional Claude `launchProfile`, name, cwd, contract, contractHash. Creates an owned shell for a fresh immutable generation. It refuses earlier unresolved/alive generations of that Agent. Different Agents share the workspace.
* `rename` / `rename-slot`: same ownership IDs plus name (slotId for Agent). Changes labels only.
* `fence`: same ownership IDs. Persists deletion snapshot and blocks new slots/initial launches/layout additions/restarts. Repeating a fence on a deleted binding does not resurrect it.
* `record-processes`: same IDs + slotId + captured processes (`pid`, `start`). Durably binds the verified live root and its captured descendants before Village closes it. Deletion requires all recorded generations absent.
* `prune-runtime`: same IDs + slotId. After recorded process-tree absence, removes a stale tab record under the layout lock only if its exact tmux session is absent. Never sends a process signal.
* `release-shell`: same IDs + slotId. Only closes that generation's idle shell, verifying tab/session/PID-start identity and no children. An absent tab with a live recorded process is not success.
* `delete`: same IDs. Requires fence, resolved launch receipts, no native processes, no unowned/manual/runtime tabs and absent owned shell processes. It invokes atomic `deleteWorkspaceIfEmpty`, then verifies workspace absence. A durable final deletion intent permits absence reconciliation after response loss; arbitrary disappearance without intent does not.

Initial launch adds `projectSlot` to the existing immutable operation/run/workspace/tab/body/contractHash/owner payload. The actual executable args use the slot contract and cwd. Claude gets an exclusive per-generation contract file, explicit session ID, hook settings, and optional model/effort profile receipt. Old slots lacking a provider remain Codex. Existing record names (`initial-codex-launch`) are retained for compatibility. The project lock serializes launch registration against the deletion fence; independent requests queue in this server. Cross-process stale locks are not stolen. Launch status adds `processAbsent`, checking recorded runner/child PID generations even when the tmux tab has vanished.

Bindings, slot contracts and deletion snapshots live under `~/.purplemux/managed-projects` with restrictive file permissions, outside workspace layout. Native session history and working directories are never removed. Direct destructive UI workspace deletion is refused for managed workspaces; public if-empty deletion also requires the internal binding's deletion fence. Manually created tabs are not silently adopted: they block Project deletion and must be resolved by their owner.

## Limits and recovery

There is no bulk adoption/move/delete operation. Existing workspaces and active sessions remain unchanged. Each remote endpoint needs the matching provider/profile capability installed; there is no legacy fallback. Remote failure is a partial Project operation, not evidence of deletion. Generation records are immutable except labels and launch receipt binding.

A crash between durable creation intent and resource receipt requires inspection; do not replay create/prepare/launch. A stale lock requires operator reconciliation while no writer exists. After a deletion response is lost, GET the binding and reconcile recorded absence; do not use generic workspace delete. Cleanup refuses PID changes and repurposed shells. Working files/native logs remain even after layout deletion.

Test evidence: local real API+CLI+native launch of two Agents, same-workspace exchange and Project deletion; `/tmp/pw-live-evidence`. Initial isolated authentication/hook prompts were resolved explicitly; their first launches were not counted as completed turns. Build/type/unit validation and baseline-suite differences are recorded in the companion village implementation report. No production Agent is part of acceptance testing.

Provider validation evidence: `/tmp/managed-provider-evidence/`. Two real Claude CLIs were launched in one Workspace with separate cwd/contract/session/process identity and explicit profile argv. The test host has no Claude login, so model response and authenticated SessionStart remain unverified. Unconfirmed test inputs remained unconfirmed after explicit process cleanup. Chromium covered real Village Project creation/multiple cards/partial and successful deletion. No real remote acceptance host was available.

A vanished initial runtime with no captured stop tree can also be reconciled when the private supervisor recorded a successful native close (exit code 0, no signal). The launch must belong to the exact slot, and both runner and spawned child PID generations must be freshly absent. Missing/failed/signalled exits and any live recorded process remain blocked. This does not infer input completion, replay work, or remove native history.
