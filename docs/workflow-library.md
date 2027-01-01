# 100 workflow examples for Mac

Choose a starting point in [Coding](#coding), [Research](#research) or [Security](#security).
Each example is a complete graph. Start with one model, or assign a different model to any step.

| If you need to… | Start with | What to bring |
|---|---|---|
| Ship a feature with a scope decision before edits | **Feature from a brief** | A project and a description of one user journey |
| Fix replies cut short by a provider | **Long reply recovery** | The local adapter and mock responses |
| Explain a chart that changed between reports | **Explain a changing rate** | Two reports, their dates and any definitions |
| Check the most important statements in a draft | **Fact check a draft** | Your text, source material and the scope of the check |
| Reconcile a move to a new workspace | **Migration reconciliation** | Two sanitized manifests and the approved mapping |
| Practice an outage handoff | **Tabletop exercise** | A continuity playbook and time to answer two questions |

## How to use a workflow

1. In **Simple**, choose a category and search. Combine words from the title, a step or the example.
   **Read only**, **Asks you** and **Needs a check** work as search terms.
2. Select a card. **Go to request** returns to the composer. **Use example** fills an empty draft
   for editing. Replace example file names, dates and goals with your own. Nothing runs until you submit.
3. Choose **View graph** to see the branches, instructions and file access. In the workflow menu,
   press **/** to search, then use the arrow keys and Enter. The inspector also shows the example.
4. Choose a folder and model. If a check is required, enter the project's actual verification command.
   Review file permissions and set a spending cap where available. Each step can make multiple model
   requests. Branches, list items and retries change the total cost.
5. Run the workflow. In Graph, follow the active step or inspect an earlier result. If the workflow
   asks for a decision, read the handoff and choose a path. **Stop** ends that branch.

Editing a preset creates a personal version under **Yours**. See [the graph guide](flows.md#build-a-workflow)
for changing steps, choosing models and running a saved setup.

![Research workflows and a selected card](images/library-research.png)

## Coding

These 34 graphs cover planning, implementation, tests and release preparation. The step count
includes alternative paths. A graph with **Asks you** pauses for a decision. For example,
**Feature from a brief** first compares a user journey with existing project patterns. You can
approve the slice, revise its scope or stop. The build path has independent reviewers for the
journey and the boundary of the change. Review the exact graph before granting edit access.

| Workflow | Outcome | Example request |
|---|---|---|
| **Feature from a brief**<br>10 steps · Asks you | Turn a request into one tested user journey. | Let readers pin one article for offline reading. Show what happens when storage is full and let them retry. |
| **API compatibility**<br>9 steps · Asks you | Change an interface while keeping old callers working. | Add cursor pagination to listOrders. Preserve the response shape for callers that omit the cursor. |
| **Schema migration**<br>11 steps · Asks you | Rehearse a staged data change on synthetic records. | Split display_name into given_name and family_name for profiles. Keep ambiguous names intact for manual review. |
| **Extract a module**<br>9 steps | Separate a responsibility and prove behavior stays put. | Extract cart total calculations from CheckoutController while preserving current rounding and refund behavior. |
| **Flaky test lab**<br>8 steps | Isolate timing and order effects before changing a test. | The autosave test occasionally expects one write but receives two. Compare it alone and after the retry tests. |
| **Performance budget**<br>9 steps | Measure a bottleneck and check the gain against a target. | Reduce median import time for the bundled 10,000-row CSV by 20% without changing row order or totals. |
| **Dependency upgrade**<br>9 steps · Asks you | Plan one version jump and contain lockfile churn. | Move the date library in the dashboard to the version pinned by the calendar workspace. Preserve existing date parsing. |
| **Bring CI back to green**<br>10 steps · Needs a check | Repair a failing check with a two-attempt limit. | The Linux build fails in the CSV importer while the Mac job passes. Find the first failing assertion and fix the portability issue. |
| **Async ordering**<br>8 steps | Reproduce stale updates with a controlled scheduler. | Typing a second search sometimes shows results from the first query. Keep the newest results even if earlier requests finish late. |
| **Offline sync**<br>10 steps · Asks you | Protect local edits across retries and reconnects. | Make offline edits to note titles survive restarts and reconnects. Keep both versions when a title changes on two devices. |
| **Accessible interaction**<br>9 steps | Repair one journey for keyboard and assistive input. | Make the file picker usable by keyboard, including cancel, selecting a result and restoring focus after the sheet closes. |
| **Localization pass**<br>6 steps | Prepare a screen for long text and right-to-left layouts. | Prepare the checkout summary for French and Arabic. Cover zero items, discounted totals, validation errors and narrow windows. |
| **Memory lifecycle**<br>8 steps | Trace retained resources across repeated open and close. | Opening and closing the preview seems to leave more resize listeners each time. Measure ten cycles and repair the owner if confirmed. |
| **Command-line feature**<br>9 steps · Asks you | Build a command with stable output and exit codes. | Add a --json option to the tasks list command. Keep existing text output as the default and return a valid empty array when no tasks exist. |
| **Release rehearsal**<br>7 steps | Check a local build and draft a release decision. | Rehearse the next desktop release against the last local tag. Check that offline help and the app icon are included. |
| **Strict typing**<br>9 steps · Needs a check | Tighten one module while preserving a clean type check. | Replace unchecked values at the profile settings boundary with precise types. Keep support for older profiles that omit optional fields. |
| **Tests that catch bugs**<br>8 steps | Prove new tests detect realistic behavior changes. | Strengthen tests for the page range selector, especially empty input, inclusive endpoints and overlapping ranges. |
| **Codebase tour**<br>7 steps · Read only | Follow a real action through the code without edits. | Show a new teammate what happens when someone exports a document, from the menu command to the file writer and error banner. |
| **Executable quickstart**<br>8 steps | Verify instructions in a clean copy and fix the guide. | Fix the quickstart in docs/getting-started.md so a new contributor can run the sample project with the documented toolchain. |
| **Incremental builds**<br>9 steps | Compare warm builds with clean outputs after an edit. | Editing an icon sometimes leaves the old asset in the bundle. Compare a clean build with the incremental web build. |
| **Trace one operation**<br>8 steps | Add useful timing and outcome signals with clean logs. | Measure how long document previews take and whether they succeed, fail or get cancelled. Keep document names and contents out of logs. |
| **File format round trip**<br>11 steps · Asks you | Keep old files readable and preserve data on save. | Add an optional highlight color to the annotation file format. Keep older files readable and preserve metadata created by newer editors. |
| **Cross-platform port**<br>7 steps | Adapt one feature and separate tested OS support from gaps. | Make project export paths work on macOS, Linux and Windows, including spaces and non-ASCII folder names. |
| **Time zones and schedules**<br>10 steps · Asks you | Pin down local time rules before fixing date behavior. | A daily reminder drifts by one hour when daylight saving time changes. Keep the chosen local reminder time in its named time zone. |
| **Responsive layout**<br>9 steps | Fix clipping, scroll traps and controls that overlap. | Fix the sidebar menu at the smallest supported window. Wheel scrolling must work over headings and blank space, and long names must leave the action buttons clickable. |
| **Undo and redo**<br>9 steps | Make edits reversible across grouped and nested actions. | Dragging several selected shapes should produce one undo entry. Restore the selection on undo and clear redo when a new edit starts. |
| **Pagination integrity**<br>8 steps | Find missing or duplicate records at page boundaries. | The activity feed sometimes skips events with identical timestamps. Show the first missing ID, fix the responsible layer and test page sizes one and two. |
| **Implementation roadmap**<br>6 steps · Read only | Break a large change into independently testable patches. | Plan the move from one hard-coded workspace to multiple saved workspaces. Keep old projects usable and separate the migration from the interface rollout. |
| **Streaming chat UI**<br>11 steps | Keep replies smooth without losing the reader’s place. | When I scroll back during a long reply, a late code block pushes me to the end. Keep the same paragraph visible until I choose Latest. |
| **Long reply recovery**<br>10 steps | Resume truncated answers and compact context safely. | Resume an answer after a length limit even when the next turn needs compaction. Preserve the full transcript and never repeat an already completed mock tool call. |
| **Model adapter parity**<br>9 steps | Compare provider wire formats with offline fixtures. | Compare our Messages and Responses adapters with equivalent fake streams. Preserve tool IDs, text order and usage when chunks arrive in different shapes. |
| **Workflow scheduling**<br>11 steps | Test graph validation, joins and bounded retries. | A diamond join sometimes runs twice when the shorter branch finishes last. Test both completion orders and keep the fallback reachable after two retries. |
| **Model usage accounting**<br>10 steps | Reconcile token counts, retries and estimated costs. | Our mock provider sends cumulative token totals and a duplicate final event. Test two parallel attempts at 3 units per million input tokens and 8 per million output tokens. |
| **Settings upgrade**<br>11 steps · Asks you | Rehearse backups and recovery on synthetic profiles. | Move the old theme field into appearance.theme while preserving unknown keys. Test a failed write and an upgrade repeated twice with synthetic settings. |

## Research

These 33 workflows use read-only steps. Some work entirely from supplied material. Others can
use public sources when tools and permissions allow. Check the indicated sources and dates before
relying on the result. A source the model could not open should remain an explicit gap.

| Workflow | Outcome | Example request |
|---|---|---|
| **Fact check a draft**<br>8 steps · Read only | Match each claim to its source and fix overstatements. | Check the six most important claims in draft.md about transit ridership. Distinguish annual totals from weekday averages and keep my writing style. |
| **Literature map**<br>8 steps · Read only | Compare methods, findings and gaps across studies. | Review studies from 2016 to 2025 on whether retrieval practice improves long-term vocabulary recall in adult language learners. Separate classroom and lab studies. |
| **Rebuild a timeline**<br>7 steps · Read only | Distinguish event dates from later reporting. | Reconstruct the introduction of CSS Grid in major browsers through 2018. Distinguish experimental flags, stable releases and changes to the specification. |
| **Choose between tools**<br>9 steps · Read only | Filter by essentials and test what changes the ranking. | Compare MkDocs, Docusaurus and Astro Starlight for a five-person documentation team. We require Markdown and static hosting. Offline search and easy upgrades matter most after that. |
| **Version impact report**<br>7 steps · Read only | Connect release notes to the features your project uses. | Assess a move from Vue 2.7 to Vue 3.5 in this repository. Focus on component events, slots and plugins. Give me a test plan for affected screens. |
| **Requirements trace**<br>6 steps · Read only | Map specification clauses to supporting evidence. | Compare the CSV import behavior described in spec.md with the parser, fixtures and tests in this folder. Prioritize quoting, blank fields and embedded newlines. |
| **Interview synthesis**<br>7 steps · Read only | Find recurring needs and preserve dissenting voices. | Use the interviews in notes/ to understand why people abandon saved searches. Separate observed obstacles from guesses and propose neutral follow-up questions. |
| **Survey breakdown**<br>8 steps · Read only | Audit denominators before comparing survey groups. | Compare satisfaction among first-time and returning attendees in survey.csv using questionnaire.md. Report counts with percentages and suppress groups under ten. |
| **A/B test review**<br>8 steps · Read only | Check whether an experiment supports a rollout. | Use plan.md and results.csv to review the onboarding A/B test. The primary metric is day-seven activation. A change of two percentage points would be meaningful. |
| **Reconcile two reports**<br>8 steps · Read only | Trace a discrepancy back to filters, dates or units. | Explain why weekly.csv and the July dashboard export disagree on active readers. Check week boundaries, duplicate accounts and refresh timestamps. |
| **Decision history**<br>7 steps · Read only | Separate approved decisions from proposals in notes. | Reconstruct our decision about the documentation launch date from minutes/. Show what was approved, what changed later and which follow-ups are still open. |
| **Reproduce a chart**<br>6 steps · Read only | Rebuild a published figure from the underlying data. | Recreate Figure 2 in report.pdf from monthly.csv. Check whether the caption describes a monthly share or a rolling average and suggest a more accurate caption. |
| **Capacity scenarios**<br>6 steps · Read only | Estimate bottlenecks and choose warning thresholds. | Our editors have 40 articles waiting. We receive 25 to 40 each week, need 45 minutes per article and have 22 to 28 editor hours a week. Model the next six weeks. |
| **Trace a quotation**<br>7 steps · Read only | Follow a public quotation back through its retellings. | Trace the saying about a picture being worth a thousand words. Separate the earliest dated appearance you can verify from later advertising slogans. |
| **Design a study**<br>8 steps · Read only | Choose a method and pilot it before collecting data. | Design a two-week pilot to learn why new contributors leave the tutorial and whether a shorter opening helps. We can run six interviews and compare existing completion counts. |
| **Decision memo**<br>7 steps · Read only | Build a recommendation and challenge its assumptions. | Use the notes in planning/ to decide whether to switch our design team to asynchronous critiques. Preserve the strongest case against the recommendation. |
| **Guided reading list**<br>7 steps · Read only | Sequence trustworthy sources for a learning goal. | I know SQL joins but have never used window functions. Build a two-hour path using free resources so I can compute a rolling average and explain the frame. |
| **Refresh a briefing**<br>7 steps · Read only | Show what changed since a dated snapshot. | Update transit-brief.md from its December 2023 baseline through December 2025. Track which planned rail openings actually began passenger service. |
| **Benchmark comparison**<br>8 steps · Read only | Decide which performance results are comparable. | Compare published startup-time results for SQLite and DuckDB when opening a small local database on a laptop. Focus on cold starts and exclude server workloads. |
| **Find usable datasets**<br>8 steps · Read only | Check coverage, definitions and joins before analysis. | Find public datasets for comparing annual bicycle commuting and protected lane length across large US cities from 2015 to 2023. Check whether boundaries and units align. |
| **Estimate an unknown**<br>8 steps · Read only | Bound an estimate using two independent approaches. | Estimate how many shelf metres we need for 12,000 mixed paperback and hardcover books. Compare average spine widths with library shelving guides and allow room for returns. |
| **Competing explanations**<br>7 steps · Read only | Find the observation that separates rival theories. | Use our anonymized attendance notes and monthly counts to explain a fall in evening workshop attendance. Consider schedule changes, registration rules and measurement errors. |
| **Reconcile terminology**<br>6 steps · Read only | Resolve conflicting names across teams and documents. | Review the help center and onboarding notes for the words project, workspace and team. Propose consistent definitions and flag places where the terms cannot be interchanged. |
| **Research handoff audit**<br>8 steps · Read only | Check whether someone else could repeat an analysis. | Audit the handoff of our library visitor study. Check whether another analyst could reproduce the three main tables in report.md using the provided data and notebooks. |
| **Product landscape**<br>7 steps · Read only | Map approaches to a problem and test apparent gaps. | Map ways small museums provide multilingual audio tours. Include browser-based products, shared devices and do-it-yourself approaches. Challenge apparent gaps for visitors without mobile data. |
| **Support trends**<br>7 steps · Read only | Count distinct problems and trace recurring friction. | Use the anonymized Q1 and Q2 support exports to identify onboarding problems. Count reopened tickets separately and check whether a new chat channel explains the increase. |
| **Citation network**<br>7 steps · Read only | See which references depend on the same evidence. | Trace the evidence behind the participation claims in review.md. Check whether several publications rely on the same national survey and show the dependencies by citation key. |
| **Prioritize research**<br>8 steps · Read only | Choose which unanswered questions to tackle first. | Use backlog.md to plan two weeks of research before our documentation redesign. We have one researcher for four days and need to decide navigation and search priorities. |
| **Architecture tradeoffs**<br>7 steps · Read only | Compare designs under the same workload and failures. | Compare synchronous image resizing with a background queue using our two design notes. Check normal demand, a tenfold upload spike and a brief worker outage. |
| **Compare language editions**<br>8 steps · Read only | Find changes in meaning across translated documents. | Compare the English and Spanish onboarding guides in docs/. Check whether the instructions, date formats and menu names lead users to the same result. |
| **Calibrate paper screening**<br>7 steps · Read only | Test a review rubric on a small shared sample. | Use criteria.md and papers.csv to pilot our review of classroom feedback studies. Test how each rule handles mixed age groups and studies that report only teacher impressions. |
| **Explain a changing rate**<br>8 steps · Read only | Separate changes in group mix from within-group trends. | Explain the change in our course completion rate between spring and autumn using counts by course level. How much reflects a different mix of introductory and advanced courses? |
| **Plan a replication**<br>7 steps · Read only | Draft a testable protocol before collecting new results. | Draft a replication of the vocabulary recall study in original.pdf for adult evening classes. List deviations from the original schedule and specify how to handle missed follow-ups. |

## Security

These 33 defensive workflows work from sanitized documents, schemas, aggregate records and
fictional scenarios. They use read-only steps and require no engagement. Keep credentials and
personal data out of the material you share. Model requests still go to your chosen provider.
Treat signoffs, status notes and test designs as drafts for review.

| Workflow | Outcome | Example request |
|---|---|---|
| **Incident timeline**<br>7 steps · Read only | Reconcile event times, impact and gaps in the record. | Reconcile the UTC service log and local-time support notes in incident/. How long was checkout affected? |
| **Incident updates**<br>6 steps · Read only | Draft consistent updates for three different audiences. | Use comms-policy.md and the sanitized outage timeline to draft the next status update for each audience. |
| **Restore evidence**<br>7 steps · Read only | Check a recovery drill against its time and data goals. | Compare our restore rehearsal notes with the four-hour recovery target and fifteen-minute data loss limit. |
| **Continuity plan**<br>6 steps · Read only | Map service dependencies into a recovery sequence. | Build a rehearsal order for restoring order intake and fulfilment with only one database operator available. |
| **Tabletop exercise**<br>9 steps · Read only · Asks you | Rehearse outage decisions with a branching scenario. | Facilitate a 30-minute tabletop for a shipping service outage using the roles and deadlines in our continuity plan. |
| **Postmortem actions**<br>6 steps · Read only | Turn a retrospective into verifiable follow-up work. | Consolidate the actions in our three incident reviews into a two-sprint backlog with measurable completion criteria. |
| **Access recertification**<br>6 steps · Read only | Prepare a role review from redacted access records. | Reconcile the anonymized quarterly role export with the access policy and list which groups need owner review. |
| **Account lifecycle**<br>5 steps · Read only | Design onboarding, transfer and offboarding handoffs. | Turn our onboarding and offboarding notes into consistent checklists, including transfers with temporary duties. |
| **Exception register**<br>6 steps · Read only | Track policy waivers through expiry and renewal. | Review the anonymized waivers as of 1 June and prepare next month’s renewal calendar under the supplied policy. |
| **Separation of duties**<br>6 steps · Read only | Check proposed role designs against approval rules. | Review the release approval matrix for a three-person team and propose backup coverage during holidays. |
| **Retention schedule**<br>6 steps · Read only | Align records, retention rules and documented holds. | Map the support-ticket catalog and archive copies to our retention policy, keeping held records separate. |
| **Privacy-safe logging**<br>6 steps · Read only | Keep logs useful while minimizing personal data. | Review our checkout telemetry schema. Keep enough information to measure retries and latency without retaining customer details. |
| **Vendor evidence review**<br>7 steps · Read only | Compare a supplier’s assurances with your requirements. | Compare the redacted storage vendor packet against our onboarding checklist and draft questions about missing evidence. |
| **Control evidence map**<br>6 steps · Read only | Index policy obligations and the records that support them. | Map our change-control standard to the evidence index for the last quarter and identify missing approvals by role. |
| **Policy change impact**<br>6 steps · Read only | Translate two policy versions into a rollout plan. | Compare the two versions of our device policy and show which onboarding instructions and quarterly reviews need to change. |
| **Patch rollout plan**<br>9 steps · Read only | Sequence approved updates with stop and rollback criteria. | Plan the approved desktop update in three maintenance windows with a pilot, health criteria and an explicit hold point. |
| **Release provenance**<br>7 steps · Read only | Trace a release from approval to the distributed artifact. | Reconcile the desktop release manifest, build summary and distribution ledger. Which artifacts have a complete approval trail? |
| **Backup coverage**<br>5 steps · Read only | Compare backup schedules with the required service levels. | Compare this quarter’s sanitized backup summaries against our policy and list the next restore rehearsals by data class. |
| **Alert workload**<br>7 steps · Read only | Measure page volume and plan a monitored review. | Compare our two monthly on-call summaries, preserving urgent notifications and accounting for days with no disposition data. |
| **Data sharing review**<br>6 steps · Read only | Minimize a proposed transfer before approval. | Review a proposed monthly service-quality export for an external partner. Can aggregated counts replace individual tickets? |
| **Asset inventory merge**<br>6 steps · Read only | Reconcile two inventories without guessing identities. | Compare the anonymized procurement and managed-device exports. Explain differences caused by retirement dates separately. |
| **Training workshop**<br>5 steps · Read only | Build role-specific exercises from your policy. | Create a workshop on sharing support records with colleagues, reporting accidental disclosure and asking for help. |
| **Change approval packet**<br>7 steps · Read only | Prepare a change board decision with explicit hold points. | Prepare our change board packet for the document storage migration using the rehearsal and acceptance records. |
| **On-call handover**<br>6 steps · Read only | Produce a redacted shift brief with ownership checks. | Prepare a one-page handover for the 08:00 UTC shift with outstanding decisions and unacknowledged work. |
| **Service retirement**<br>7 steps · Read only | Plan a controlled retirement with records preserved. | Review our legacy reporting service retirement plan against the consumer migration tracker and records holds. |
| **Evidence sampling plan**<br>8 steps · Read only | Design a repeatable sample for a controls review. | Plan a 40-item review across three change types with different quarterly volumes. Show coverage of the smallest group. |
| **Report intake**<br>6 steps · Read only | Organize safety reports for responsible follow-up. | Consolidate this week’s anonymized safety reports and identify acknowledgements due under our intake policy. |
| **Notification drill**<br>5 steps · Read only | Rehearse a call tree using role names and deadlines. | Design a call-tree practice session covering normal response, an absent primary and a shift change. Use fictional roles only. |
| **Model data policy**<br>8 steps · Read only | Match AI use cases to documented provider policies. | Use our internal AI policy and supplied provider term sheets to compare public product copy, anonymized support metrics and internal drafts. |
| **Synthetic test data**<br>7 steps · Read only | Design realistic fixtures without copying live records. | Design synthetic order fixtures for split shipments and refunds using our schema notes only. Include expected results and consistent fictional IDs. |
| **Permission prompts**<br>8 steps · Read only | Plan proportionate permissions and user controls. | Design the folder picker and permission flow for a desktop note importer. Users should still be able to paste a note when they decline. |
| **Migration reconciliation**<br>8 steps · Read only | Prove what survived a move using two manifests. | Reconcile the redacted before and after manifests for a workspace migration. Check archived tasks and attachment counts as well as active tasks. |
| **Redaction acceptance tests**<br>7 steps · Read only | Define what a support export may safely include. | Design acceptance tests for a desktop support bundle. Omit user content and preserve only the signals needed to explain a failed import. |
