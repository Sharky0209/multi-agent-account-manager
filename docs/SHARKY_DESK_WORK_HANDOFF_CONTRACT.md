# SharkyDesk Work handoff contract

This contract defines the mobile-to-desktop work handoff. A UI button is not
considered functional until the operation is accepted, read back, assigned,
and completed through these states.

## Stable identity

Every handoff has one immutable `operation_id`. Retries with the same ID are
idempotent and return the existing operation. A new operation must never be
created by replaying a timed-out HTTP request.

Required request fields are `operation_id`, `task_card_id`, `title`,
`instruction`, `source`, and `target_account_id`. `target_account_id` is the
resolved Muse account UUID and is never inferred from a nickname.

## Endpoints

```text
POST /sharkydesk-mobile/v1/work/handoff
GET  /sharkydesk-mobile/v1/work/{operation_id}
POST /sharkydesk-mobile/v1/work/{operation_id}/complete
```

All requests use the existing device-scoped Bearer token and `X-Device-Id`.
The server must return `service: "sharkydesk-mobile"`, `protocol`, and a
`capabilities` array from `/status`.

## State machine

```text
needs_attention -> queued -> assigned -> running -> awaiting_result -> done
                                      \-> failed
                                      \-> expired
```

`done` requires a result or deliverable reference. `failed` and `expired`
require a human-readable error. The mobile client must display `unknown` when
the server cannot prove the current state.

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

