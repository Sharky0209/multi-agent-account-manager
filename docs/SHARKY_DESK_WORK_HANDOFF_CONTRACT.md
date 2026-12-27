# SharkyDesk Work handoff contract

This contract defines the mobile-to-desktop work handoff. A UI button is not
considered functional until the operation is accepted, read back, assigned,
and completed through these states.

## Stable identity

Every handoff has one immutable `operation_id`. Retries with the same ID are
idempotent and return the existing operation. A new operation must never be
created by replaying a timed-out HTTP request.

Every request carries `operation_id`, `task_card_id`, `title`, `instruction`,
`source: "sharky-mobile"`, `source_kind` (desktop or group), `card_revision`
(source update time in milliseconds), and `target_account_id`. The last field
is the verified desktop assignee UUID, independent of any group owner. The
workbench resolves the default Sharky identity through the pinned Muse A slot.
Only providers returning a live, verified identity and an executor can receive
work. Dot and GPT currently have no verified workbench executor.

## Endpoints

```text
POST /sharkydesk-mobile/v1/work/handoff
GET  /sharkydesk-mobile/v1/work/{operation_id}
GET  /sharkydesk-mobile/v1/snapshot
GET  /sharkydesk-mobile/v1/wechat-todo/snapshot
POST /sharkydesk-mobile/v1/wechat-todo/command
GET  /sharkydesk-mobile/v1/wechat-todo/receipts/{operation_id}
```

All requests use the existing device-scoped Bearer token and `X-Device-Id`.
The server must return `service: "sharkydesk-mobile"`, `protocol: 1`, and
`capabilities` from `/status`. The client accepts either a name array or the
gateway's existing map of feature flags. Only literal true flags enable a route.
`work_snapshot`, `work_handoff`, `work_status` and `wechat_todo` are
negotiated independently. Shared legacy and reviewer credentials do not grant
access to the new routes. Neither the phone nor a reviewer may mark an
operation complete over HTTP. The workstation reads its original receipt.

## State machine

```text
needs_attention -> queued -> assigned -> running -> awaiting_result -> done
                                      \-> failed
                                      \-> expired
```

`done` requires a result or deliverable reference. `failed` and `expired`
require a human-readable error. The mobile client must display `unknown` when
the server cannot prove the current state. A verified reply without a final
result and verification statement is routed to `needs_attention`.

## Handoff response

```json
{
  "service": "sharkydesk-mobile",
  "protocol": 1,
  "operation_id": "op_...",
  "task_card_id": "card_...",
  "target_account_id": "uuid",
  "status": "queued",
  "server_task_id": "task_...",
  "updated_at": 0
}
```

The completion response must include the same IDs, final status, result
summary, optional deliverables, and `updated_at`. The desktop snapshot must
expose the same operation so the mobile client can independently read it back.

## Acceptance gates

- capability negotiation succeeds without exposing tokens
- repeated handoff with one `operation_id` creates one server task
- target Muse UUID is preserved end to end
- mobile readback sees `queued`, `assigned`, `running`, and final state
- completion updates both the desktop snapshot and the mobile task card
- HTTP timeout leaves state `unknown` and never replays automatically
- a real desktop and a real iPhone verify the complete chain

## Existing desktop workbench mapping

The installed Sharky workbench already has a guarded Muse handoff path. Its
current local contract uses `participantId`, `conversationId`, `stateDir`,
`resultFile`, and a prompt sent through the verified Muse CLI. The mobile API
adapter must map the HTTP operation to that path rather than create a second
Muse sender. The adapter must preserve the target account identity, the
operation ID, the result file, and the existing no-replay guard. A successful
HTTP response means only that the workbench accepted the handoff. Completion
still requires the existing Muse receipt and a Desk snapshot readback.

## Isolated integration

Run `node desktop/workbench/wire-work.cjs <extracted-workbench-main.cjs> <relayServer.cjs> <new-output-directory>`.
The script checks both entry points and writes three source files into a new
directory. The first two belong inside the desktop app's workbench package.
The third belongs in the companion relay. A normal desktop release must
package both parts together. This script never edits a running installation.

The relay exposes the adapter only after its existing loopback authorization.
The candidate gateway in `desktop/relay/mobile` requires the existing device
claim store and explicit local settings. Both `work` and `wechatTodo` default
to false. Preserve the gateway's relative path to `wechat-assistant` and its
existing credentials, discovery, listener and launch configuration. Workbench
status reads the existing multi-source board with only task metadata projected
to the device. Missing sources set `partial`. Workspace-local to-dos and group
cards can be delegated. External business records stay read-only.

Run `node --test desktop/relay/mobile/work.test.cjs` for anonymous HTTP and
restart tests, and `node scripts/sharky-work-ui.mjs` after the frontend build for
mobile interactions. Tests do not run a real worker or establish iOS acceptance.

