// Every independent worker receives the test boundary, including a worker
// copied into another workflow. No recipe needs access to a live installation.
import { model, reader, recipe } from "./steps.mjs";

const offline =
  "Use only project source, synthetic fixtures and in-process mocks. Keep tests offline with temporary storage. Never access live profiles, credentials or provider services.";
function app(id, name, about, steps, lines, tip, example) {
  for (const node of Object.values(steps)) {
    if (node.kind !== "ask") node.prompt += "\n\n" + offline;
  }
  return recipe("code-" + id, "Build", name, about, steps, lines, { tip, example });
}
const report = (prompt) => model(prompt, { files: "read" });
const decide = (prompt, ...answers) => ({ kind: "decide", files: "read", prompt, answers });
const trial = (prompt) =>
  model(
    prompt +
      " Use this disposable copy. Verify isolation before running anything. Give expected and observed results, the command and any skipped cases.",
    { talk: "new", files: "copy" },
  );

export const apps = [
  app(
    "stream-ui",
    "Streaming chat UI",
    "Keep replies smooth without losing the reader’s place.",
    {
      "Trace the stream": reader(
        "Map the path from decoded events to stored messages, render commits and the final flush. Identify which events must be delivered immediately and which text deltas can share a frame.",
      ),
      "Scroll ownership": reader(
        "Locate the scroll container, follow-latest flag and how the view anchors a reader when content above grows. Include navigation away, remounts and user-initiated scrolling. Cite the handlers.",
      ),
      "Script a replay": model(
        "Build a deterministic local test fixture before changing the UI. Drive bursty fragments, a delayed layout change and a stop event on a controllable clock. Record expected text, event order and scroll anchors at named checkpoints. List how to run it.",
      ),
      "Frame pacing": trial(
        "Replay with a slow renderer. Count delivered fragments, commits per frame, peak backlog and terminal flushes. Compare reconstructed text exactly to the source, including multibyte text and split Markdown.",
      ),
      "Reader positions": trial(
        "Replay while following, after scrolling up, after switching views and after returning to latest. Compare the visible anchor and offset before and after late layout changes. Distinguish intended scrolling from a jump.",
      ),
      "Target confirmed?": decide(
        "Which measured behavior violates the request? Select Repair only for a repeatable mismatch or a clearly specified missing behavior. Identify the affected checkpoints.",
        "Repair",
        "Hold",
      ),
      "Replay notes": report(
        "Keep the reproducible fixture, explain what the measurements establish and ask for the missing trace or acceptance threshold. Leave the UI code unchanged.",
      ),
      "Repair rendering": model(
        "Fix the demonstrated boundary. Coalesce display updates without dropping stored events. Bound queued work, respect user scroll intent, flush final content once and detach listeners on unmount. Keep the fixture’s expected behavior intact. On retry target only the failed checkpoint.",
      ),
      "Verify under load": trial(
        "Repeat every checkpoint in {{Script a replay}} with fast and slow delivery, including cancellation immediately before a scheduled frame. Compare exact content, anchor drift, queue size and frame commits with the baseline in {{Frame pacing}} and {{Reader positions}}.",
      ),
      "Still broken?": decide(
        "Retry only for an observed regression with a specific repair. Otherwise finish and state whether the run passed or lacked evidence.",
        "Retry",
        "Finish",
      ),
      "Stream report": report(
        "Compare before and after per checkpoint. Include the final replay result, unverified cases and any remaining failure. Explain how to reproduce the interaction manually.",
      ),
    },
    [
      "Request > Trace the stream > Script a replay",
      "Request > Scroll ownership > Script a replay > Frame pacing > Target confirmed?",
      "Script a replay > Reader positions > Target confirmed?",
      "Target confirmed?:Hold > Replay notes",
      "Target confirmed?:Repair > Repair rendering > Verify under load > Still broken?",
      "Still broken?:Retry > Repair rendering x1",
      "Still broken?:Retry > Stream report",
      "Still broken?:Finish > Stream report",
    ],
    "Describe where the reader loses their place or where rendering falls behind. A timed mock stream separates lost content from scroll drift, then tests one focused repair with at most one retry.",
    "When I scroll back during a long reply, a late code block pushes me to the end. Keep the same paragraph visible until I choose Latest.",
  ),
  app(
    "continuation",
    "Long reply recovery",
    "Resume truncated answers and compact context safely.",
    {
      "Stop signals": reader(
        "Trace how length limits, context exhaustion, normal completion, user stop, provider refusal, budget limits and network interruptions reach the UI. Cite the source of each signal and flag ambiguous outcomes.",
      ),
      "Saved progress": reader(
        "Map the durable cursor, message IDs, completed tool receipts and pending tool arguments. Identify when output becomes visible relative to the checkpoint and what survives reopening.",
      ),
      "Continuation rules": report(
        "Define a transition table for completion, continuation, compaction and explicit handoff. Preserve user constraints, accepted work, pending state and completed receipts. Require progress, a finite retry limit and budget headroom. Treat ambiguous side effects as requiring confirmation. List synthetic traces with expected final states.",
      ),
      "Boundaries clear?": decide(
        "Can the requested behavior be added with explicit stop semantics, preserved guardrails and a reliable distinction between committed and pending work? Name any missing contract.",
        "Ready",
        "Unclear",
      ),
      "Clarify the contract": report(
        "Give the proposed transitions, unresolved states and the exact sample event or decision needed before changing recovery behavior. Leave files untouched.",
      ),
      "Implement recovery": model(
        "Implement the agreed transitions behind the existing adapter. Compact older context separately from the user-visible transcript. Reconcile overlap by stable IDs or confirmed offsets. Never execute incomplete arguments, repeat committed effects, retry a refusal or override stop and spend limits. Add offline regression tests with a fake transport and an effect counter.",
      ),
      "Replay interruptions": trial(
        "Use {{Continuation rules}} to interrupt before and after a checkpoint, mid-argument and after an effect receipt. Reopen the synthetic session. Compare the final transcript and effect count against an uninterrupted run.",
      ),
      "Shrink the window": trial(
        "Force several context reductions and an output limit using tiny mock windows. Check retained constraints, pending work, ordered visible output and continuation counts. Exercise repeated no-progress replies and verify the finite handoff.",
      ),
      "Review stop paths": reader(
        "Compare the new transitions to {{Stop signals}} and {{Saved progress}}. Trace user stop, explicit refusal, unknown outcome and budget exhaustion. Flag any automatic retry after a terminal event with a file reference.\n{{changes}}",
      ),
      "Recovery matrix": report(
        "Give each simulated interruption, expected and observed state, duplicate count and remaining uncertainty. Explain when users can resume and when confirmation is needed. Distinguish tested behavior from assumptions about real providers.",
      ),
    },
    [
      "Request > Stop signals > Continuation rules",
      "Request > Saved progress > Continuation rules > Boundaries clear?",
      "Boundaries clear?:Unclear > Clarify the contract",
      "Boundaries clear?:Ready > Implement recovery > Replay interruptions > Recovery matrix",
      "Implement recovery > Shrink the window > Recovery matrix",
      "Implement recovery > Review stop paths > Recovery matrix",
    ],
    "Name the cutoff or restore problem. A state table separates recoverable limits from deliberate stops, then mock interruptions test transcript continuity and duplicate effects.",
    "Resume an answer after a length limit even when the next turn needs compaction. Preserve the full transcript and never repeat an already completed mock tool call.",
  ),
  app(
    "provider-fixtures",
    "Model adapter parity",
    "Compare provider wire formats with offline fixtures.",
    {
      "Internal events": reader(
        "Identify the app’s canonical request, streamed events, tool records, usage and final status. Trace which fields downstream code relies on and which differences are intentional.",
      ),
      "Provider contracts": reader(
        "From the adapter code, supplied specifications and synthetic examples, map each requested protocol version and its capability flags. Flag undocumented fields and unsupported features. Never infer a live catalog.",
      ),
      "Mapping table": report(
        "Map equivalent fields in both directions per protocol. Mark exact, lossy, unsupported and unknown conversions. Specify expected internal events for one shared synthetic conversation and how unsupported options should be surfaced.",
      ),
      "Enough evidence?": decide(
        "Are the relevant wire contracts and intended fallback behavior documented well enough to make a narrow change? Name the first missing piece.",
        "Implement",
        "Need samples",
      ),
      "Fixture request": report(
        "Return the supported subset and a template listing the synthetic events, expected output and protocol version needed to resolve the ambiguity. Leave adapters untouched.",
      ),
      "Align adapters": model(
        "Add protocol fixtures with an in-memory transport. Exercise paired streamed and non-streamed responses. Repair demonstrated mapping gaps while preserving provider-specific capabilities, error status and supported reasoning settings. Never silently claim parity where fields cannot be translated.",
      ),
      "Inspect edge cases": {
        kind: "each",
        over: "lines",
        together: 3,
        files: "read",
        lines:
          "Fragmented UTF-8 and empty text deltas\nInterleaved tool calls with separate IDs\nUsage arriving after the final content block",
        prompt:
          "Trace {{item}} through the two implementations against {{Mapping table}}. Name the fixture, expected normalized sequence and any missing assertion. Treat unsupported behavior explicitly.",
      },
      "Replay both formats": trial(
        "Feed identical logical conversations through every fixture in {{Mapping table}}. Compare normalized content order, tool argument boundaries, call IDs, usage and finish reason. Include unknown optional events and a terminal error. Never dispatch tools.",
      ),
      "Compatibility report": report(
        "Return a provider-by-feature matrix with fixture evidence. List intentional differences, unsupported behaviors, unexpected mismatches and the command to rerun the contract tests. Label all results as simulated.",
      ),
    },
    [
      "Request > Internal events > Mapping table",
      "Request > Provider contracts > Mapping table > Enough evidence?",
      "Enough evidence?:Need samples > Fixture request",
      "Enough evidence?:Implement > Align adapters > Inspect edge cases > Compatibility report",
      "Align adapters > Replay both formats > Compatibility report",
    ],
    "Name the adapters and provide synthetic protocol examples. The workflow builds a shared conversation, compares normalized events and reports which features each implementation actually supports.",
    "Compare our Messages and Responses adapters with equivalent fake streams. Preserve tool IDs, text order and usage when chunks arrive in different shapes.",
  ),
  app(
    "dag-scheduler",
    "Workflow scheduling",
    "Test graph validation, joins and bounded retries.",
    {
      "Editor rules": reader(
        "Trace graph import and editor validation. Identify how they classify unreachable steps, duplicate edges, branch labels, cycles and retry limits. Give one tiny example of each accepted or rejected shape.",
      ),
      "Scheduler rules": reader(
        "Trace queue admission, branch selection, joins, concurrency limits and cancellation in the executor. Explain when a skipped branch ceases to block a join and how each retry is counted.",
      ),
      "Visit expectations": report(
        "Define expected visits independently of the implementation. Use a diamond, a conditional skip, a failed sibling, an invalid cycle and a bounded retry with fallback. List allowed partial orders, visit counts, terminal status and validation errors.",
      ),
      "Simulate paths": trial(
        "Construct miniature graphs from the visit table with fake steps and a controllable completion queue. Reverse sibling completion order and cancel during a join. Bound the simulation by the expected event count and capture the smallest divergence.",
      ),
      "Compare guarantees": reader(
        "Check {{Editor rules}} against {{Scheduler rules}} and the visit table. Identify where the editor accepts a shape the scheduler cannot honor or where the expected contract is ambiguous.",
      ),
      "Contract settled?": decide(
        "Is there a reproducible discrepancy with a clear intended outcome? Separate contradictory requirements from implementation defects.",
        "Fix",
        "Clarify",
      ),
      "Graph evidence": report(
        "Give the smallest graph, expected visits from {{Visit expectations}}, observations and missing decision. Leave the scheduler unchanged.",
      ),
      "Align graph behavior": model(
        "Add the minimal failing graph as a deterministic test. Correct the responsible validation or scheduling rule. Preserve intentional bounded loops, deliver each active branch once, and propagate stop signals. Avoid timing sleeps and dependence on sibling order.",
      ),
      "Reverse completion": trial(
        "Recheck {{Visit expectations}} with reversed completion, a single worker and multiple workers. Assert no duplicate joins, abandoned waits or execution after cancellation. Capture the retry count and exhausted fallback.",
      ),
      "Round trip": trial(
        "Save and reload each graph in {{Visit expectations}} in temporary storage. Compare the validation result, endpoint IDs, labels and retry limits before and after serialization.",
      ),
      "Execution table": report(
        "Give expected and actual node visits, any invalid shape still accepted, evidence for stop and fallback behavior, and remaining gaps. Include a small example users can rebuild in the editor.",
      ),
    },
    [
      "Request > Editor rules > Visit expectations",
      "Request > Scheduler rules > Visit expectations > Simulate paths > Contract settled?",
      "Visit expectations > Compare guarantees > Contract settled?",
      "Contract settled?:Clarify > Graph evidence",
      "Contract settled?:Fix > Align graph behavior > Reverse completion > Execution table",
      "Align graph behavior > Round trip > Execution table",
    ],
    "Describe a stuck or duplicated step. Controlled schedules compare what the graph editor permits with the paths the executor takes, including skipped branches and retries.",
    "A diamond join sometimes runs twice when the shorter branch finishes last. Test both completion orders and keep the fallback reachable after two retries.",
  ),
  app(
    "usage-meter",
    "Model usage accounting",
    "Reconcile token counts, retries and estimated costs.",
    {
      "Usage semantics": reader(
        "Trace reported input, cached input, output and reasoning tokens across the requested adapters. Identify cumulative versus incremental counters and totals that already include subcategories. Cite local definitions.",
      ),
      "Rate units": reader(
        "Read only the supplied synthetic rate table and project schema. Identify denomination, unit size, effective version, unknown rates and rounding policy. Use no real pricing or account information.",
      ),
      "Attribution path": reader(
        "Map how attempt IDs, retries, parallel workers and duplicate final events flow into per-step, per-run and aggregate totals. Identify where a partial charge can be dropped or counted twice.",
      ),
      "Expected ledger": report(
        "Create a small independent calculation with fictional rates and integer minor units or decimal arithmetic. Include cache hits, an interrupted attempt, a retry, a duplicate final event and an unknown rate. Distinguish reported counts, estimates and unknowns. State every assumption.",
      ),
      "Rules specified?": decide(
        "Can expected entries be calculated without guessing about counter overlap, rate units or duplicate identity? Unknown rates may stay unknown if the intended display is defined.",
        "Yes",
        "Unclear",
      ),
      "Accounting questions": report(
        "Show the illustrative ledger, unresolved rules and a concrete example where two interpretations produce different totals. Request the smallest missing definition before edits.",
      ),
      "Correct metering": model(
        "Encode the synthetic ledger as independent expected values. Fix attribution or conversion at the earliest responsible layer. Count distinct reported attempts while deduplicating repeated events. Preserve unknowns, avoid double billing included subtotals and round at the agreed boundary. Never alter real records or spending controls.",
      ),
      "Replay counters": trial(
        "Replay {{Expected ledger}} in different chunk orders with duplicate terminal usage, missing usage and simultaneous workers. Compare exact units per attempt and verify that repeated receipt delivery does not inflate totals.",
      ),
      "Check presentation": reader(
        "Follow {{Expected ledger}} into the totals and labels. Confirm the visible subtotal reconciles with its parts and the interface distinguishes zero, unknown and estimated amounts. Include partial results and missing rates.\n{{changes}}",
      ),
      Reconciliation: report(
        "Return one row per synthetic attempt with expected, observed and difference. Reconcile the known subtotal separately from missing prices. Explain the fix and any cases requiring provider confirmation. Do not imply an actual invoice was checked.",
      ),
    },
    [
      "Request > Usage semantics > Expected ledger",
      "Request > Rate units > Expected ledger",
      "Request > Attribution path > Expected ledger > Rules specified?",
      "Rules specified?:Unclear > Accounting questions",
      "Rules specified?:Yes > Correct metering > Replay counters > Reconciliation",
      "Correct metering > Check presentation > Reconciliation",
    ],
    "Provide a synthetic usage trace and fictional rates. An independent ledger separates overlapping counters, duplicate events, missing prices and rounding before changes to the meter.",
    "Our mock provider sends cumulative token totals and a duplicate final event. Test two parallel attempts at 3 units per million input tokens and 8 per million output tokens.",
  ),
  app(
    "settings-upgrade",
    "Settings upgrade",
    "Rehearse backups and recovery on synthetic profiles.",
    {
      "Stored versions": reader(
        "From schema code and test fixtures, list supported versions, defaults, unknown keys, explicit empty values and precedence rules. Treat credential references only as opaque placeholders. Never inspect installed data.",
      ),
      "Startup sequence": reader(
        "Trace startup, initial writes, concurrent launch behavior and downgrade handling. Identify when an old file might be overwritten before a migration succeeds and how to detect interrupted state.",
      ),
      "Migration proposal": report(
        "Propose the smallest versioned change with a verified backup before replacement, atomic commit, idempotent rerun and a clear restore path. Give old and expected synthetic fixtures, preserve unknown fields and reject unsupported future versions. State which project files would change.",
      ),
      "Approve project edits": {
        kind: "ask",
        prompt:
          "Prepare migration code and tests in this project using synthetic profiles only? Installed settings will stay untouched.",
        answers: ["Prepare code", "Plan only", "Stop"],
      },
      "Keep the proposal": report(
        "Give the reviewed mapping, restore checklist and unresolved compatibility choices. Leave the project and all profiles unchanged.",
      ),
      "Implement upgrade": model(
        "Implement the approved migration and tests in the project only. Use explicit temporary fixture paths with no fallback to real profiles. Keep original bytes recoverable, validate writes before commit and preserve failure evidence. Never invoke an installed app or service. On retry address only the demonstrated defect.",
      ),
      "Interrupt writes": trial(
        "Use {{Migration proposal}} with an injected filesystem failure before backup, during temporary write and before replacement. Restart the test harness after each interruption. Confirm a complete old or new profile remains recoverable and validate restored synthetic bytes.",
      ),
      "Check compatibility": trial(
        "Use the synthetic fixtures in {{Migration proposal}}. Try each old version twice, an interrupted upgrade, unknown fields, a future version and two overlapping opens. Compare expected values and check that unsupported data stays unchanged.",
      ),
      "Ready to use?": decide(
        "Require direct fixture evidence for preservation, idempotence and recovery. Retry only a specific code defect. Hold if tests cannot be isolated or assumptions are unresolved.",
        "Ready",
        "Retry",
        "Hold",
      ),
      "Recovery handoff": report(
        "Report the simulated failures or missing evidence. Identify the affected version, recovery guarantees still unproven and the smallest safe follow-up. Recommend holding rollout. State that no installed profile was migrated.",
      ),
      "Upgrade notes": report(
        "Summarize project changes, supported versions and evidence per interruption point. Explain how to run the isolated rehearsal and how the implemented restore path works. Distinguish synthetic verification from a real migration.",
      ),
    },
    [
      "Request > Stored versions > Migration proposal",
      "Request > Startup sequence > Migration proposal > Approve project edits",
      "Approve project edits:Plan only > Keep the proposal",
      "Approve project edits:Prepare code > Implement upgrade > Interrupt writes > Ready to use?",
      "Implement upgrade > Check compatibility > Ready to use?",
      "Ready to use?:Retry > Implement upgrade x1",
      "Ready to use?:Retry > Recovery handoff",
      "Ready to use?:Hold > Recovery handoff",
      "Ready to use?:Ready > Upgrade notes",
    ],
    "Specify the old and new settings formats. Approve project edits before migration code is written, then rehearse interrupted writes, restore and repeated launches in disposable profiles.",
    "Move the old theme field into appearance.theme while preserving unknown keys. Test a failed write and an upgrade repeated twice with synthetic settings.",
  ),
];
