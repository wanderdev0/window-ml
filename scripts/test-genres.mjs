// test-genres.mjs — the GENRES table scripts/test.mjs runs by name and scripts/test-slot.mjs expands to count a job's files.
//
// The table lives here, not in scripts/test.mjs, because the queue reads it too: a test run is booked for no more
// workers than the files it will run (scripts/test-slot.mjs). This module imports nothing that starts a runner.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { duplicateObjectKeys } from "./js-scan.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const ALL = readdirSync(path.join(ROOT, "tests"))
    .filter((f) => /\.test\.(js|mjs)$/.test(f)).sort();

// The named genres. Membership is by FILE because the thing that makes a file slow (a jsdom document, a
// node:vm extension world, a real CPython) is not visible in what it imports — cdp-stream is 20 seconds
// with no marker at all, it simply awaits a lot.
const GENRES = {
    panel: {
        about: "the sidebar UI, against a real jsdom document",
        files: [
            "bench-vars-reach.test.mjs",
            "chart-gestures.test.mjs",
            "code-diff.test.mjs",
            "code-tools.test.mjs",
            "context-container.test.mjs",
            "file-links.test.mjs",
            "fold-badges.test.mjs",
            "json-tree-strings.test.mjs",
            "json-tree-theme.test.mjs",
            "json-tree.test.mjs",
            "legend.test.mjs",
            "live-hold.test.mjs",
            "output-cell.test.mjs",
            "pointer-gone.test.mjs",
            "raw-view.test.mjs",
            "run-log-view.test.mjs",
            "run-state-console-editor.test.mjs",
            "run-state-console-live.test.mjs",
            "run-state-view.test.mjs",
            "settings-switch.test.mjs",
            "sidebar-agent-run.test.js",
            "sidebar-agent-step.test.js",
            "sidebar-answer.test.js",
            "sidebar-approval.test.js",
            "sidebar-asks.test.js",
            "sidebar-bench-stop.test.js",
            "sidebar-card.test.js",
            "sidebar-event-lane.test.js",
            "sidebar-export.test.js",
            "sidebar-live-call.test.js",
            "sidebar-output.test.js",
            "sidebar-prompt-display.test.js",
            "sidebar-render-kinds.test.js",
            "sidebar-resource.test.js",
            "sidebar-session.test.js",
            "sidebar-settings.test.js",
            "sidebar-start-card.test.js",
            "sidebar-vram.test.js",
            "stacked-area.test.mjs",
            "step-settle.test.mjs",
            "table-grid-pages.test.js",
            "tip.test.mjs",
            "tooltip-layer.test.mjs",
            "views.test.mjs",
        ],
    },
    // Text shown as it is (src/sidebar/visible-text.tsx): hidden characters marked wherever a person approves.
    visible: {
        about: "text on an approval surface: control, direction and invisible characters marked, in arguments, names, reasons, rendered Markdown and tips",
        files: [
            "visible-approval-text.test.mjs",
            "visible-outside-readers.test.mjs",
            "visible-outside-text.test.mjs",
            "visible-rendered-text.test.mjs",
            "visible-settings-rows.test.mjs",
            "visible-site-reason.test.mjs",
            "visible-text.test.mjs",
        ],
    },
    // The repo's own checks (scripts/check-*.mjs): broken doc links, JSDoc that contradicts its code, the prompt
    // review's age, and notebooks committed without the evidence they were run.
    checks: {
        about: "the repo's own checks: doc links, JSDoc, the prompt review's age, notebooks run as committed, the build's pin refusal, the reviewer pick",
        files: [
            "build-pin.test.mjs",
            "check-doc-links.test.mjs",
            "check-jsdoc.test.mjs",
            "check-notebooks.test.mjs",
            "check-prompt-review.test.mjs",
            "review-load.test.mjs",
        ],
    },
    // The session archive: the SQL both surfaces run (src/archive/db.ts), the same statements proven under a second
    // SQLite build, the bridge the phone keeps its copy over, and the Settings section that manages the folder.
    archive: {
        about: "the session archive: its SQL under two SQLite builds, the phone's bridge to it, and the folder section",
        files: [
            "archive-bridge.test.mjs",
            "archive-db.test.mjs",
            "archive-portable.test.mjs",
            "archive-section.test.mjs",
        ],
    },
    // The browser's tabs as the worker sees them: a tab's favicon, whether it is ready or was replaced, and the list of sends to one.
    tab: {
        about: "tabs as the worker sees them: favicons, readiness, a tab replaced under its id, and the list of every send by tab id",
        files: [
            "tab-favicons.test.mjs",
            "tab-ready.test.mjs",
            "tab-replaced.test.mjs",
            "tab-send-sites.test.mjs",
        ],
    },
    // Reading a PDF (docs/dev/pdf.md): the page measurements and the classifier, the reader over pdf.js's legacy build and
    // the synthetic fixtures, the host over a fake worker.
    pdf: {
        about: "reading a PDF: page measurements, the classifier, the reader on the synthetic fixtures, the worker host",
        files: [
            "pdf-classify.test.mjs",
            "pdf-fixtures.test.mjs",
            "pdf-host.test.mjs",
            "pdf-measure.test.mjs",
            "pdf-read.test.mjs",
        ],
    },
    // The view language (PROVENANCE_TEMPLATES.md): what a template admits and refuses, its type-check as TSX, and its
    // LITERAL text against tsc's own emit.
    view: {
        about: "the view language: what level 1 admits and refuses, level 2 against a value, the reference render against tsc's emit, the TSX type-check, LITERAL text against tsc's emit, the iteration cap, the worker's compile and ml.view from code, and the `| view:` embed that finds, checks and draws a compiled view, and the View component docs sections against the compile",
        files: [
            "view-compile-readonly.test.mjs",
            "view-compile-worker.test.mjs",
            "view-conformance.test.mjs",
            "view-copy-trust.test.mjs",
            "view-docs.test.mjs",
            "view-embed.test.mjs",
            "view-from-code.test.mjs",
            "view-grammar.test.mjs",
            "view-item-cap.test.mjs",
            "view-refusals.test.mjs",
            "view-render.test.mjs",
            "view-table.test.mjs",
            "view-tsx-parity.test.mjs",
            "view-unquoted-jsx.test.mjs",
            "view-value.test.mjs",
        ],
    },
    // Secrets (SECRET_HANDLES.md, site-access.md): the registry of values held as secrets, the scrub that keeps them out
    // of what a page or the model reads, as each crossing applies it and over a ranged read, and the input that takes one.
    secrets: {
        about: "secrets: the registry, the scrub at each crossing, the length-preserving mask, and the secret input",
        files: [
            "code-reads-fakes.test.mjs",
            "live-history-mask-run.test.mjs",
            "live-history-mask.test.mjs",
            "registry-encryption.test.mjs",
            "registry-unreadable-run.test.mjs",
            "registry-unreadable.test.mjs",
            "scrub-clip-sites.test.mjs",
            "scrub-clip-worker.test.mjs",
            "secret-input.test.mjs",
            "secret-mask.test.mjs",
            "secret-registry.test.mjs",
            "secret-scan-reference.test.mjs",
            "secret-scrub-crossings.test.mjs",
            "secret-vault.test.mjs",
            "served-table.test.mjs",
            "served-text-worlds.test.mjs",
            "served-text.test.mjs",
        ],
    },
    // `/files` (FILE_ATTACHMENTS.md, "`/files/` read by range, and `ml.fs`"): the ranged reader over the shelf, the
    // offscreen document's source for it, the synchronous channel Python's mount is served over, and the mount itself.
    files: {
        about: "/files: the ranged reader and its write side, the store of run-made files and its own hide check, its source over the shelf, the channel, the Python mount, files.list with its files-changed hint, the panel's read-only mounts over the host's roots, a session's own folder on the host, and a cell's edits as diffs with the person's rows of them on the stored step",
        files: [
            "agent-files-cell.test.mjs",
            "agent-files-hide.test.mjs",
            "agent-files.test.mjs",
            "cell-edits-line.test.mjs",
            "cell-edits-run.test.mjs",
            "cell-edits-tool.test.mjs",
            "cell-edits.test.mjs",
            "deleted-slot.test.mjs",
            "deref-file-names.test.mjs",
            "files-actions.test.mjs",
            "files-attached.test.mjs",
            "files-attachments.test.mjs",
            "files-change-hint.test.mjs",
            "files-channel-fake.test.mjs",
            "files-delete-attached.test.mjs",
            "files-delete-journal.test.mjs",
            "files-delete-store.test.mjs",
            "files-deleted-path.test.mjs",
            "files-deleted-slot-view.test.mjs",
            "files-dialogs.test.mjs",
            "files-host.test.mjs",
            "files-list-command.test.mjs",
            "files-list-serve.test.mjs",
            "files-lost-line.test.mjs",
            "files-manage-command.test.mjs",
            "files-manage-serve.test.mjs",
            "files-mount-py.test.mjs",
            "files-mount-real.test.mjs",
            "files-new-name.test.mjs",
            "files-panel-mounts.test.mjs",
            "files-read.test.mjs",
            "files-sweep-offscreen.test.mjs",
            "files-sweep-tasks.test.mjs",
            "files-sweep.test.mjs",
            "hide-snapshot.test.mjs",
            "ml-fs-parity.test.mjs",
            "ml-fs.test.mjs",
            "offscreen-cell-edits.test.mjs",
            "offscreen-files-manage.test.mjs",
            "ranged-reader-cell.test.mjs",
            "ranged-reader-names.test.mjs",
            "ranged-reader-rename-hidden.test.mjs",
            "ranged-reader-splice.test.mjs",
            "ranged-reader-store-hide.test.mjs",
            "ranged-reader-write.test.mjs",
            "ranged-reader.test.mjs",
            "redteam-files-read.test.mjs",
            "session-folder.test.mjs",
            "shown-file-name.test.mjs",
            "step-edits-export.test.mjs",
            "step-edits-hub.test.mjs",
            "step-edits-page.test.mjs",
            "step-edits-reduce.test.mjs",
            "step-edits-row.test.mjs",
            "step-edits-store.test.mjs",
            "step-edits.test.mjs",
            "sw-agent-files.test.mjs",
            "text-file-at-rest.test.mjs",
        ],
    },
    // Backup and restore (docs/dev/backup.md): the file format and the keys, the storage-key inventory held to the sources,
    // the settings collect/preview/apply, the backup file over the archive's SQLite, and the sequence that drives them.
    backup: {
        about: "backup and restore: the file format, the key inventory against the sources, settings preview and apply, the file, the keyring",
        files: [
            "backup-file.test.mjs",
            "backup-format.test.mjs",
            "backup-inventory.test.mjs",
            "backup-keyring.test.mjs",
            "backup-run.test.mjs",
            "backup-settings.test.mjs",
            "chat-record.test.mjs",
        ],
    },
    // Detached tasks (docs/spec/ASYNC_CALLS.md, docs/dev/async-calls.md): a detached call's result as the run reads and
    // shows it, a finished task starting the run's next turn, and a session's task counts on its index row.
    task: {
        about: "detached tasks: the result the run reads, a finished task starting a turn, the counts on a session's row, an isolated exec's lease, a detached cell's asks",
        files: [
            "ask-by.test.mjs",
            "exec-expect-note.test.mjs",
            "exec-lease.test.mjs",
            "ml-names-python.test.mjs",
            "ml-tasks-isolated.test.mjs",
            "ml-tasks-no-tab.test.mjs",
            "ml-tasks-readonly-python.test.mjs",
            "ml-tasks-readonly.test.mjs",
            "ml-tasks-wire.test.mjs",
            "set-approval-between-turns.test.mjs",
            "sign-in-docs.test.mjs",
            "task-ask-card-lines.test.mjs",
            "task-ask-card.test.js",
            "task-ask-code-cut.test.mjs",
            "answer-hold.test.mjs",
            "card-answer-covers.test.mjs",
            "sidebar-answer-covers.test.js",
            "shell-viewer-said.test.mjs",
            "task-ask-deck-rules.test.mjs",
            "task-ask-deck.test.js",
            "task-ask-detached-exec.test.mjs",
            "task-ask-detached-run.test.mjs",
            "task-ask-drivers.test.mjs",
            "task-ask-ended-rows.test.mjs",
            "task-ask-ends.test.mjs",
            "task-ask-excerpt.test.mjs",
            "task-ask-expires.test.mjs",
            "task-ask-export.test.mjs",
            "task-ask-queue.test.mjs",
            "task-ask-reader.test.mjs",
            "task-ask-reduce.test.mjs",
            "task-ask-refusals.test.mjs",
            "task-ask-rest-host.test.mjs",
            "task-ask-restart.test.mjs",
            "task-ask-step.test.mjs",
            "task-ask-wiring.test.mjs",
            "task-calls-after-end.test.mjs",
            "task-feed.test.mjs",
            "task-from-code.test.mjs",
            "task-person-read.test.mjs",
            "task-readback-stop.test.mjs",
            "task-readback-unread.test.mjs",
            "task-row.test.mjs",
            "task-say.test.mjs",
            "task-starts-turn.test.mjs",
            "task-table-refused.test.mjs",
            "task-tail-pointer.test.mjs",
            "task-turn.test.mjs",
            "task-waits.test.mjs",
            "view-only-answers.test.mjs",
        ],
    },
    // The exports of a session (docs/dev/export.md): the Markdown and print documents, the JSON one with its schema.
    export: {
        about: "a session's exports: the Markdown file and the print document, what is text and what is Markdown in them, the JSON export and its schema",
        files: ["export.test.mjs", "export-outside.test.mjs", "export-json.test.mjs", "export-schema.test.mjs", "export-subcall-total.test.mjs", "export-volatile.test.mjs", "session-notes-export.test.mjs"],
    },
    // Tables (docs/dev/wire-and-fetch.md, docs/plan/repl/ML_TABLE.md): the one table type and its parsers, a table's
    // summary, the `ml.table("…")` literals a cell names, and an `ml.table` answer made ready for the sandbox.
    table: {
        about: "tables: the parsers and the one table type, summaries, ml.table's literal scan and its answer's bytes",
        files: [
            "records-paths.test.mjs",
            "records-sources.test.mjs",
            "records-table.test.mjs",
            "redteam-table-records.test.mjs",
            "table-answer.test.mjs",
            "table-data.test.mjs",
            "table-file-names.test.mjs",
            "table-fit.test.mjs",
            "table-literals.test.mjs",
            "table-summary.test.mjs",
        ],
    },
    // The function surface (docs/spec/FUNCTION_SURFACE.md): the switch that offers the survey tools as exec functions,
    // the result hints worded from a run's offer (survey-hints.ts) at every site that words one, and the tools a page
    // offers a person-started run (`ml.offerTools`).
    "function-surface": {
        about: "the function surface switch, the survey hints worded from a run's offer, and the tools a page offers a run",
        files: [
            "function-surface-dialect.test.mjs",
            "function-surface-runs.test.mjs",
            "function-surface.test.mjs",
            "page-ask-guard.test.mjs",
            "page-ask.test.mjs",
            "page-card-args.test.mjs",
            "page-card-tree.test.mjs",
            "page-offer-tools.test.mjs",
            "survey-hints-host.test.mjs",
            "survey-hints-sites.test.mjs",
            "survey-hints-worker.test.mjs",
            "survey-hints.test.mjs",
        ],
    },
    // An approved exec of a run: its route, and the names that last across execs (docs/spec/ONE_EXECUTOR.md section 9).
    exec: {
        about: "an approved exec: which world it runs in, the names it leaves for later execs, its label and its trace",
        files: [
            "exec-names-host.test.mjs",
            "exec-names-plan.test.mjs",
            "exec-names-scope.test.mjs",
            "exec-names.test.mjs",
            "exec-page-label.test.mjs",
            "exec-trace.test.mjs",
            "exec-world.test.mjs",
        ],
    },
    // The read-only exec dialect: the parser and mediated evaluator, and each member a survey may call for free
    // (`ml.pipe`, `ml.jsonPath`, `ml.current`). Four files, so a change to the dialect has its own suite; its rule
    // (adversarial + halting + failure tests on every extension) is in AGENTS.md.
    readonly: {
        about: "the read-only exec dialect (src/readonly-exec.ts) and the free members a survey calls",
        files: [
            "current-page-run.test.mjs",
            "readonly-convert.test.mjs",
            "readonly-current.test.mjs",
            "readonly-dates.test.mjs",
            "readonly-exec.test.mjs",
            "readonly-globals.test.mjs",
            "readonly-idioms.test.mjs",
            "readonly-jsonpath.test.mjs",
            "readonly-ml-table.test.mjs",
            "readonly-names.test.mjs",
            "readonly-owned-result.test.mjs",
            "readonly-pipe.test.mjs",
            "readonly-sh.test.mjs",
            "readonly-soundness.test.mjs",
            "readonly-stream.test.mjs",
            "readonly-tokenlist.test.mjs",
            "readonly-while.test.mjs",
            "sw-survey-sh.test.mjs",
        ],
    },
    // The run's curated answer: the set and its tool's core, the pointers it designates and their dedup against the
    // prose, and the worker-held set's page-side view (`AnswerLog`) with the replay of what a page-side script reports.
    answer: {
        about: "the run's curated answer (answer-set.ts): the set, its designated outputs, and the worker-held set's page-side log",
        files: [
            "answer-dedup.test.mjs",
            "answer-log.test.mjs",
            "answer-set.test.mjs",
            "answer-tokens.test.mjs",
        ],
    },
    // The worker's half of a run's vision (site-access part 3): its masked capture, the geometry-only host look and
    // locate run over, the verify after an action, and the answer's media and python's image cropped there.
    "worker-vision": {
        about: "the worker's vision: its capture, its geometry-only host, the verify, and the answer's media and python's image",
        files: [
            "review-media.test.mjs",
            "worker-media.test.mjs",
            "worker-verify.test.mjs",
            "worker-vision-host.test.mjs",
            "worker-vision.test.mjs",
        ],
    },
    // The resource panel's pure model: /api/info and /api/ps into bands, the events the lane draws, whose each model
    // was, and what a plot keeps of a run at the width it is drawn. The UI over it is `panel`'s.
    card: {
        about: "the HUD card in the page: its composer and draft, the fit to the page, bringing a session, search",
        files: [
            "card-bring.test.mjs",
            "card-composer-draft.test.mjs",
            "card-fit.test.mjs",
            "card-search.test.mjs",
        ],
    },
    resource: {
        about: "the resource panel's pure model: bands, events, ownership, and thinning a run to the plot's width",
        files: [
            "resource-decimate.test.mjs",
            "resource-events.test.mjs",
            "resource-model.test.mjs",
            "resource-ownership.test.mjs",
        ],
    },
    // Everything named `fetch-*`, which is two subjects the filename prefix alone joins: the page's fetch
    // machinery (the cache's budget, the ladder's presentation both sinks share, a relative URL resolved against
    // its page, a fetched JSON body kept as JSON) and the release-download scripts the CI gates fetch binaries
    // with (fetch-hub's retry and fallback, fetch-host's pin).
    fetch: {
        about: "the fetch surface: the page's cache and the ladder's presentation, a relative URL resolved against its page, a fetched JSON body kept as JSON, and the release downloads fetch-hub and fetch-host retry and pin",
        files: [
            "fetch-cache.test.mjs",
            "fetch-canon-host.test.mjs",
            "fetch-canon.test.mjs",
            "fetch-field-hint.test.mjs",
            "fetch-host-pin.test.mjs",
            "fetch-hub-asset.test.mjs",
            "fetch-json-kind.test.mjs",
            "fetch-ladder.test.mjs",
            "fetch-lease-host.test.mjs",
            "fetch-lease.test.mjs",
            "fetch-target.test.mjs",
            "local-address.test.mjs",
        ],
    },
    ext: {
        about: "the extension's own worlds — background, relay, CDP, the page loop",
        files: [
            "agent.test.js",
            "background.test.js",
            "bgrun.test.mjs",
            "cdp-stream.test.mjs",
            "delegation.test.mjs",
            "dom-query.test.mjs",
            "isolated-pointer.test.mjs",
            "ml-wire.test.mjs",
            "pipe-backtracking.test.mjs",
            "relay.test.js",
            "replay.test.mjs",
            "start-card-cap.test.mjs",
            "tools-shadow.test.mjs",
            "trusted-input.test.mjs",
            "vision-characterize.test.mjs",
            "vision-host.test.mjs",
        ],
    },
    // What a hostile page must NOT get: the red-team pass for every tool, member and page-started message. Each
    // property is a test with a positive control, and the suite is the one to run after any security-relevant change.
    // Membership is a GLOB, not a list: every `tests/redteam-*.test.mjs` that no other genre names is this genre's,
    // so a new row file needs no edit here (five PRs went dirty this week over exactly that line). A row another
    // genre names keeps that genre's home — the CPython gate (`python`, `python-host`) is the case in the tree —
    // and a file claimed by two genres runs twice. The two names the glob cannot see stay explicit.
    redteam: {
        about: "what a hostile page must NOT get: every tool, member and page-started message, each property a test",
        get files() {
            const others = new Set(Object.entries(GENRES)
                .filter(([n]) => n !== "redteam" && n !== "core")
                .flatMap(([, g]) => g.files));
            return ALL.filter((f) => /^redteam-.*\.test\.mjs$/.test(f) && !others.has(f))
                .concat(["redteam.test.js", "lapsed-ask-redteam.test.mjs"]);
        },
    },
    // The chat page's own logic (the client store, the view prefs, the local host) and the check that its web build
    // never reaches `chrome`. Its browser half is Playwright: `npm run test:chat` runs both.
    chat: {
        about: "the chat page (src/chat/): store, hosts, view prefs, and the web bundle's no-chrome check",
        files: [
            "access-late-session.test.mjs",
            "access-tab-read.test.mjs",
            "chat-core.test.mjs",
            "chat-layout.test.mjs",
            "chat-open-address.test.mjs",
            "chat-restyle.test.mjs",
            "chat-view-embed.test.mjs",
            "chat-waiting.test.mjs",
            "chat-web-bundle.test.mjs",
            "dock-layout.test.mjs",
            "drafts.test.mjs",
            "local-host.test.mjs",
            "native-bridge.test.mjs",
            "session-access.test.mjs",
            "session-groups.test.mjs",
            "task-rows.test.mjs",
        ],
    },
    // The hub is its own world — HPKE, certificates, sealed commands, the replay window — and thirteen files of it
    // sat in `core`, where "run the hub tests" meant running a hundred and twenty-three. Named for the same reason
    // panel and ext are: a subsystem you can change on its own is one you should be able to test on its own.
    hub: {
        about: "the hub client (src/hub/): HPKE, seals, keyring, pairing, revocation, streams",
        files: [
            "hub-chat-words.test.mjs",
            "hub-client.test.mjs",
            "hub-connection.test.mjs",
            "hub-host.test.mjs",
            "hub-hpke.test.mjs",
            "hub-keyring-vault.test.mjs",
            "hub-pair-flow.test.mjs",
            "hub-pairing.test.mjs",
            "hub-revocation.test.mjs",
            "hub-runtime.test.mjs",
            "hub-seal.test.mjs",
            "hub-stream.test.mjs",
            "hub-support.test.mjs",
            "pairing-client.test.mjs",
        ],
    },
    // The phone app's own logic and the bridge it speaks. Its SCREENS are Maestro's (tests/mobile/), which this
    // runner never sees; what is here is what runs without a device.
    mobile: {
        about: "the phone app (mobile/): its list, its attachments, its drafts, which sheet owns Back, the native bridge and search, its update check",
        files: [
            "app-update.test.mjs",
            "mobile-attach.test.mjs",
            "mobile-backup.test.mjs",
            "mobile-drafts.test.mjs",
            "mobile-imports.test.mjs",
            "mobile-list.test.mjs",
            "mobile-sheet-open.test.mjs",
            "native-bridge.test.mjs",
            "native-search.test.mjs",
            "tap-feedback.test.mjs",
        ],
    },
    // THE SESSION CONTRACT and the worker's side of it: what a runtime answers, what the index records, what a
    // relay forwards. Nine files that are one subject, and they were spread through `core` where nothing said so.
    session: {
        about: "the session contract (src/session-*.ts, sw-sessions): commands, index, relay, store, titles, and the namespace a page's sessions are filed under",
        files: [
            "background-sessions.test.js",
            "page-session-key.test.mjs",
            "page-session-origin.test.mjs",
            "page-session-upgrade.test.mjs",
            "python-ns-dropped-sw.test.mjs",
            "reducer-runtime-key.test.mjs",
            "reducer-seal.test.mjs",
            "run-seal.test.mjs",
            "session-commands.test.mjs",
            "session-host.test.mjs",
            "session-index.test.mjs",
            "session-notes-worker.test.mjs",
            "session-notes-mask.test.mjs",
            "session-notes.test.mjs",
            "session-publisher.test.mjs",
            "session-relay.test.mjs",
            "session-storage-stats.test.mjs",
            "session-store.test.mjs",
            "session-title.test.mjs",
            "shell-session-relay.test.mjs",
            "sw-chat.test.mjs",
        ],
    },
    // The model's proposal tools: a policy or a manifest or library it drafts, the card the person sees, what is stored.
    propose: {
        about: "propose_policy, propose_manifest (a program manifest or a tier 3 library) and propose_files_rule (a hiding rule): the drafts, their cards, what is stored on approval",
        files: [
            "files-rule-proposal.test.mjs",
            "propose-library-redteam.test.mjs",
            "propose-library.test.mjs",
            "propose-manifest.test.mjs",
            "propose-policy-redteam.test.mjs",
            "propose-policy.test.mjs",
            "python-install.test.mjs",
        ],
    },
    // The policy store's own tests by name prefix: the worker's ask over a policy, a policy lifted from a call, the model's proposals of one, and the effective view of a session.
    policy: {
        about: "the policy store's consumers and views: asks over a policy, the lifter and its tree, proposals, and a session's effective rows",
        files: [
            "policies-session-view-handler.test.mjs",
            "policy-ask-worker.test.mjs",
            "policy-effective-view.test.mjs",
            "policy-lift.test.mjs",
            "policy-proposals.test.mjs",
            "policy-tree.test.mjs",
            "sh-breadth.test.mjs",
        ],
    },
    "files-panel": { about: "the chat page's files panel: its tree, list and grid, the path bar, and the grid's thumbnails (what it may ask for, the cache, the queue of four), and the file overlay a row opens (docs: its bytes live only while it is open), and the folders on disk it shows read-only", files: [
        "file-preview-overlay.test.mjs",
        "file-preview-sheet.test.mjs",
        "files-panel-roots.test.mjs",
        "files-panel.test.mjs",
        "files-roots.test.mjs",
        "files-selection.test.mjs",
        "files-thumbs-grid.test.mjs",
        "files-thumbs.test.mjs",
        "files-tile-name.test.mjs",
        "xlsx-preview.test.mjs",
        "xlsx-read.test.mjs",
    ] },
    thumb: { about: "files.thumbnail's offscreen side: the image header and its EXIF orientation, the server's bounds and read cap, the image workers' slots and their wiring, the drawing host's queue, and what may reach it", files: [
        "thumb-host.test.mjs",
        "thumb-image-header.test.mjs",
        "thumb-image-workers.test.mjs",
        "thumb-orientation.test.mjs",
        "thumb-reach.test.mjs",
        "thumb-worker-slot.test.mjs",
    ] },
    electricity: { about: "the price of a box's electricity: flat, two-rate and dynamic (hourly spot) prices, a stretch's energy split by hour, the guard, and old records read by new code", files: [
        "electricity-dynamic.test.mjs",
        "electricity-guard.test.mjs",
        "electricity-price.test.mjs",
        "electricity-upgrade.test.mjs",
        "energy-stretch.test.mjs",
    ] },
    privacy: { about: "privacy mode: the switch and its restart match, every worker choke point, the order a run's start and end take under it, and the session rows that never name a covered page", files: [
        "privacy-mode-gates.test.mjs",
        "privacy-mode.test.mjs",
        "privacy-run-order.test.mjs",
        "privacy-session-rows-sw.test.mjs",
        "privacy-session-rows.test.mjs",
    ] },
    crash: { about: "a page crash in a run's tab: the latch that ends the turn, the loop's end of it, the session row's crashed field and its clears, the Reload's handler and senders, and the panel's crash line", files: [
        "crash-ends-turn-run.test.mjs",
        "crash-ends-turn.test.mjs",
        "crash-page-fan.test.mjs",
        "crash-surface-panel.test.mjs",
        "crash-surfaces.test.mjs",
    ] },
    send: { about: "a person's message on its way to a run: read by the model once or refused with a reason, around a move of the run, and the table that keeps one sent twice from arriving twice", files: [
        "send-dedupe-sent.test.mjs",
        "send-dedupe-worker.test.mjs",
        "send-dedupe.test.mjs",
        "send-during-move-gates.test.mjs",
        "send-during-move.test.mjs",
        "send-move-replaced.test.mjs",
        "send-refused-composer.test.mjs",
        "send-stopped.test.mjs",
    ] },
    nav: { about: "a run's tab moving: the navigation barrier, the hand-over off an approved site, and the arrival judgement on every commit", files: [
        "handover-offer.test.mjs",
        "nav-arrival-host.test.mjs",
        "nav-arrival.test.mjs",
        "nav-barrier.test.mjs",
        "nav-handover.test.mjs",
        "nav-navigate-redteam.test.mjs",
    ] },
    bench: {
        about: "the benchmark harness (tests/e2e/bench/): its spec matrix, metrics, viewer, server, page, sweep log, scoreboard, memory readings, the box's event stream and the held runs' screens",
        files: [
            "bench-box.test.mjs",
            "bench-cli-help.test.mjs",
            "bench-cost.test.mjs",
            "bench-crash.test.mjs",
            "bench-descriptor.test.mjs",
            "bench-electricity.test.mjs",
            "bench-files.test.mjs",
            "bench-lanes.test.mjs",
            "bench-live-spend.test.mjs",
            "bench-memory-budget.test.mjs",
            "bench-memory-card.test.mjs",
            "bench-memory-limit.test.mjs",
            "bench-memory.test.mjs",
            "bench-metrics.test.mjs",
            "bench-no-tab.test.mjs",
            "bench-page.test.mjs",
            "bench-policies.test.mjs",
            "bench-regress.test.mjs",
            "bench-scores.test.mjs",
            "bench-serve.test.mjs",
            "bench-specs.test.mjs",
            "bench-spend-predict.test.mjs",
            "bench-spend.test.mjs",
            "bench-status.test.mjs",
            "bench-stop.test.mjs",
            "bench-stream.test.mjs",
            "bench-sweeps.test.mjs",
            "bench-sync.test.mjs",
            "bench-viewer.test.mjs",
        ],
    },
    // The Python sandbox's host side with no Pyodide: the offscreen document's routing and the idle reap through fake
    // Workers, the prelude's environment and the table sources. Fast; `python` below is the real interpreter.
    "python-host": { about: "the Python sandbox's host side without Pyodide: offscreen routing, the idle reap, the env, table sources, the install verdict and its candidate, the platform scan's note, a cell's lease and detach, the outside mark, what the bench's variables tab reaches", files: [
        "bench-vars-reach.test.mjs",
        "pkg-archive.test.mjs",
        "pkg-card.test.mjs",
        "pkg-index.test.mjs",
        "pkg-install-offscreen.test.mjs",
        "pkg-mirror.test.mjs",
        "pkg-pep.test.mjs",
        "pkg-scan-note.test.mjs",
        "pkg-verdict.test.mjs",
        "python-entry-post.test.mjs",
        "python-env.test.mjs",
        "python-keep-fixes.test.mjs",
        "python-lease-offscreen.test.mjs",
        "python-lease-stop-names.test.mjs",
        "python-lease.test.mjs",
        "python-ns-dropped.test.mjs",
        "python-outside-mark.test.mjs",
        "python-stored-key.test.mjs",
        "python-reap.test.mjs",
        "python-run-namespace.test.mjs",
        "python-start-packages.test.mjs",
        "python-table-sources.test.mjs",
        "redteam-pkg-scan-note.test.mjs",
        "redteam-python-inside-level.test.mjs",
        "redteam-python-keep.test.mjs",
        "redteam-python-lease.test.mjs",
        "redteam-python-ml-points-page.test.mjs",
        "redteam-python-outside-mark.test.mjs",
    ] },
    python: { about: "real CPython in Pyodide (self-skips without dist/pyodide)", files: [
        "local-address-py.test.mjs",
        "pkg-install-fatal-worker.test.mjs",
        "pkg-install-py.test.mjs",
        "pkg-scan-py.test.mjs",
        "pyodide-no-cdn.test.mjs",
        "python-bench-stop.test.mjs",
        "python-bench-values.test.mjs",
        "python-bench-vars-monitoring.test.mjs",
        "python-cell-names.test.mjs",
        "python-ctx-slot.test.mjs",
        "python-dialect-buffer-args.test.mjs",
        "python-dialect-callers.test.mjs",
        "python-dialect-inside.test.mjs",
        "python-dialect-library-redteam.test.mjs",
        "python-dialect-library.test.mjs",
        "python-dialect-out-args.test.mjs",
        "python-dialect-str-kind.test.mjs",
        "python-dialect-vectors-wasm.test.mjs",
        "python-dialect-vocab.test.mjs",
        "python-inside-drawn.test.mjs",
        "python-inside-posts.test.mjs",
        "python-kernel-death.test.mjs",
        "python-lockdown.test.mjs",
        "python-matplotlib.test.mjs",
        "python-ml-points.test.mjs",
        "python-os-inside.test.mjs",
        "python-outside-plant.test.mjs",
        "python-putback.test.mjs",
        "python-read-csv-inside.test.mjs",
        "python-read-csv-nomount.test.mjs",
        "python-read-csv-worker.test.mjs",
        "python-returned-table.test.mjs",
        "python-run-namespace-py.test.mjs",
        "python-sleep.test.mjs",
        "python-spend-queue.test.mjs",
        "python-table-charge.test.mjs",
        "python-worker-bridges.test.mjs",
        "python.test.mjs",
        "records-python.test.mjs",
        "redteam-hard-python-cancel.test.mjs",
        "redteam-hard-python-lockdown.test.mjs",
        "redteam-hard-python-realm.test.mjs",
        "redteam-ml-tasks-python.test.mjs",
        "redteam-page-tool-python.test.mjs",
        "redteam-python-callers.test.mjs",
        "redteam-python-decimal.test.mjs",
        "redteam-python-dialect-buffer-args.test.mjs",
        "redteam-python-dialect-c-methods.test.mjs",
        "redteam-python-dialect-coverage.test.mjs",
        "redteam-python-dialect-vocab.test.mjs",
        "redteam-python-hold.test.mjs",
        "redteam-python-inside.test.mjs",
        "redteam-python-kernel-death.test.mjs",
        "redteam-python-lockdown.test.mjs",
        "redteam-python-ml-points.test.mjs",
        "redteam-python-os-subset.test.mjs",
        "redteam-python-read-csv.test.mjs",
        "redteam-python-regex-backtrack.test.mjs",
        "redteam-python-sandbox.test.mjs",
        "redteam-python-table-shape.test.mjs",
        "redteam-python-table.test.mjs",
        "redteam-shared-packages-realm.test.mjs",
        "redteam-shared-packages-window.test.mjs",
        "redteam-shared-packages.test.mjs",
        "regex-corpus-core.test.mjs",
        "regex-cost-core.test.mjs",
        "shared-packages-full-py.test.mjs",
        "shared-packages-py.test.mjs",
    ] },
    // The tools a page offers a run, called from its code: one subject, five files by name prefix.
    // The keys and clicks a run sends through the debugger: where one lands, and what the extension's own UI takes meanwhile.
    trusted: { about: "trusted input: where a run's click or key may land, and what the extension's own UI in that tab decides while it is sent", files: [
        "trusted-target.test.mjs",
        "trusted-window-reads.test.mjs",
        "trusted-window-ui-settings.test.mjs",
        "trusted-window-ui.test.mjs",
        "trusted-window.test.mjs",
    ] },
    "tool-calls": { about: "one tool by itself: running a call, what its return value reads as, its short and full description, the timing protocol of a remote one", files: [
        "tool-answer.test.mjs",
        "tool-details.test.mjs",
        "tool-empty-text.test.mjs",
        "tool-exec.test.mjs",
        "tool-protocol.test.mjs",
    ] },
    stopped: { about: "a call whose turn was stopped: it does not start, writes nothing after its stop, and gives up what it was given", files: [
        "stopped-call-fetch.test.mjs", "stopped-call-local-tools.test.mjs", "stopped-call-mark.test.mjs", "stopped-call-turn.test.mjs", "stopped-call-order.test.mjs", "stopped-call-runs.test.mjs", "stopped-call-sheet.test.mjs", "stopped-call-slots.test.mjs", "stopped-call-writes.test.mjs", "stopped-turn-routes.test.mjs",
        "redteam-stopped-call-state.test.mjs",
    ] },
    "page-tools": { about: "the tools a page offers a run: the prompt line, the listing and one tool's help, a cut answer's line, a stopped turn, how a session shows them", files: [
        "page-tool-cut-line.test.mjs",
        "page-tool-equal-routes.test.mjs",
        "page-tool-help-label.test.mjs",
        "page-tool-prompt.test.mjs",
        "page-tool-route.test.mjs",
        "page-tool-stopped-turn.test.mjs",
        "page-tools-session.test.mjs",
    ] },
    // The runner's own tools: the queue, the test finders, the timing warnings and the live rows' opt-in gate. One
    // subject, five files by name prefix.
    runner: {
        about: "the test runner's own tools: the start of the test files, the machine-wide queue, test-index, test-cover, the timing warnings, and the live rows' LIVE=1 gate",
        files: [
            "live-rows.test.mjs",
            "run-test-files.test.mjs",
            "test-cover.test.mjs",
            "test-index.test.mjs",
            "test-slot.test.mjs",
            "test-times.test.mjs",
        ],
    },
    // The queue's other half: what of it may run on the test box instead of here.
    "test-box": {
        about: "sending a test run to the test box: the client, what of a change may go, and which waiting run goes by itself",
        files: [
            "box-patch.test.mjs",
            "test-slot-box.test.mjs",
            "test-slot-part.test.mjs",
            "test-slot-place.test.mjs",
        ],
    },
    // What a page may do through window.ml, as the worker decides it: the answer caps, the gate on a page-started message,
    // what is reachable from a page, and the `page` policy consumer for the tools a page offers.
    page: {
        about: "what a page may do through window.ml: answer caps, the page gate, reachability, and the page-offered tools' policy consumer",
        files: [
            "page-answer-caps.test.mjs",
            "page-gate.test.mjs",
            "page-offer-proxy.test.mjs",
            "page-policy.test.mjs",
            "page-reachable.test.mjs",
        ],
    },
    live: { about: "opt-in (LIVE=1, set by asking for this genre), hits the configured backend", files: ["live.test.js"] },
};
const claimed = new Set(Object.values(GENRES).flatMap((g) => g.files));
GENRES.core = {
    about: "everything else: pure modules, fast",
    get files() { return ALL.filter((f) => !claimed.has(f)); },
};

// AN OBJECT LITERAL HIDES A DUPLICATE KEY: the later entry wins and the earlier one is dead. GENRES once listed
// `fetch` twice — the first entry named fetch-target.test.mjs — so that file ran in no named genre and nothing
// said so. Read from the SOURCE, since the runtime object has already collapsed the pair.
const duplicated = duplicateObjectKeys(readFileSync(fileURLToPath(import.meta.url), "utf8"), "GENRES");
if (duplicated.length) {
    throw new Error(`scripts/test-genres.mjs: GENRES lists ${duplicated.length} genre key(s) more than once: ${duplicated.join(", ")}\nMerge each into one entry — an object literal keeps only the last, so the earlier entry's files are dropped.`);
}

export { ALL, GENRES };
