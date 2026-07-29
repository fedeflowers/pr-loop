export const meta = {
  name: 'pr-graph',
  description: 'Verified-PR agent graph: plan → fan-out sonnet implementers → deterministic gate → fan-out sonnet verifiers → adversarial refutation → loop until the verifiers agree',
  whenToUse: 'Turn a confirmed GOAL (issue or task) into a reviewed, verified change. Launched by /pr-loop after the GOAL is frozen and confirmed by the user.',
  phases: [
    { title: 'Bootstrap', detail: 'resolve config, seed the run dir + markdown mailbox, freeze GOAL' },
    { title: 'Plan', detail: 'one planner writes PLAN.md and a disjoint work breakdown' },
    { title: 'Implement', detail: 'implement-lead dispatches; sonnet implementers edit in parallel' },
    { title: 'Gate', detail: 'integrator merges, writes IMPLEMENTATION.md, runs unit tests + lint' },
    { title: 'Verify', detail: 'verify-lead derives checks; sonnet verifiers find, sonnet refuters attack' },
    { title: 'Integration', detail: 'preflight + the diff-selected integration subset (once, after SHIP)' },
    { title: 'Report', detail: 'impact graph, report.html, pr_body.md' },
  ],
}

// ---------------------------------------------------------------------------
// pr-graph — the pr-loop pipeline expressed as a graph instead of a session loop.
//
// The orchestration (loops, branching, quorum, thrash guard) lives HERE, in
// deterministic JavaScript. Agents only do work; the script decides what runs
// next. Intermediate results stay in script variables, so no context rot.
//
// Nodes coordinate through markdown files in the run dir (the "mailbox"):
//   GOAL.md           frozen mission          written once (Bootstrap), read-only after
//   PLAN.md           the plan                written by planner + implement-lead
//   IMPLEMENTATION.md what was built          written by the integrator
//   VERDICT.md        the verify side's call  written by verify-lead
//   HISTORY.md        change history          appended by BOTH leads, every iteration
//   LOG.md            flight recorder         appended by every single-instance node
//   STATE.md          loop metadata           written by the integrator + finalizer
//
// Write-race rule: only single-instance nodes (bootstrap, planner, leads,
// integrator, reporter) touch the shared mailbox files. Fan-out agents
// (implementers, verifiers, refuters) write ONLY their own scratch file under
// impl/ or verify/. The leads merge. This is why nothing needs file locking.
//
// Isolation note: implementers deliberately share one working tree (no
// isolation:'worktree'). The implement-lead assigns disjoint files, and an
// implementer that needs a file outside its assignment must stop and report
// instead of widening scope. Worktrees would isolate the edits from each other
// and require a merge step the gate cannot verify.
// ---------------------------------------------------------------------------

const A = args || {}

const GOAL_TEXT = A.goal || A.task || ''
const ISSUE = A.issue || ''
const BRANCH_HINT = A.branch || ''
const STAMP = A.timestamp || ''            // clock access is unavailable here (it breaks resume)
const MAX_ITERATIONS = clampInt(A.maxIterations, 1, 6, 3)
const MAX_IMPLEMENTERS = clampInt(A.maxImplementers, 1, 12, 6)
const REFUTERS = clampInt(A.refuters, 1, 5, 2)
const SKIP_INTEGRATION = A.skipIntegration === true
const LENSES = Array.isArray(A.lenses) && A.lenses.length
  ? A.lenses
  : ['spec-coverage', 'correctness', 'edge-cases-and-regressions', 'agent-rules-compliance', 'security']

const MODELS = A.models || {}
// Fan-out roles are cheap and numerous -> sonnet by default.
// Lead roles inherit the session model unless the caller overrides them.
const IMPLEMENTER_MODEL = MODELS.implementer || 'sonnet'
const VERIFIER_MODEL = MODELS.verifier || 'sonnet'

function clampInt(v, lo, hi, dflt) {
  const n = typeof v === 'number' ? Math.floor(v) : parseInt(v, 10)
  if (!Number.isFinite(n)) return dflt
  return Math.min(hi, Math.max(lo, n))
}

function range(n) {
  const out = []
  for (let i = 0; i < n; i++) out.push(i)
  return out
}

// Build agent opts, dropping an unset model so the agent inherits the session model.
function leadOpts(label, phaseName, schema, role) {
  const o = { label, phase: phaseName, schema }
  const m = MODELS[role]
  if (m) o.model = m
  return o
}

if (!GOAL_TEXT) {
  return { error: 'pr-graph requires args.goal — the frozen, user-confirmed GOAL text. Run /pr-loop, which freezes the GOAL before launching this workflow.' }
}

// ---------------------------------------------------------------------------
// Schemas — every structured node returns validated JSON, so the script can
// branch on real data instead of parsing prose.
// ---------------------------------------------------------------------------

const S_BOOTSTRAP = {
  type: 'object',
  required: ['ok', 'runDir', 'skillDir', 'py', 'branch', 'commands'],
  properties: {
    ok: { type: 'boolean' },
    error: { type: 'string' },
    runDir: { type: 'string', description: 'absolute path of the run directory' },
    runId: { type: 'string' },
    skillDir: { type: 'string' },
    py: { type: 'string' },
    branch: { type: 'string', description: 'the feature branch actually checked out' },
    productName: { type: 'string' },
    agentRulesFile: { type: 'string' },
    rulesChecklist: { type: 'string', description: 'the numbered compliance checklist, verbatim' },
    commands: {
      type: 'object',
      required: ['unitTest', 'lint'],
      properties: {
        unitTest: { type: 'string' }, lint: { type: 'string' }, format: { type: 'string' },
        pytest: { type: 'string', description: 'legacy name for reproTest' },
        reproTest: { type: 'string', description: 'command that runs ONE named test (commands.repro_test, else commands.pytest)' },
        integrationEnv: { type: 'string' },
        integrationPreflight: { type: 'string' }, packagePrefix: { type: 'string' },
        srcRoot: { type: 'string' },
      },
    },
  },
}

const S_PLAN = {
  type: 'object',
  required: ['approach', 'tasks'],
  properties: {
    approach: { type: 'string' },
    risks: { type: 'array', items: { type: 'string' } },
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'title', 'files', 'provingTest', 'description'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          files: { type: 'array', items: { type: 'string' }, description: 'files this task owns EXCLUSIVELY' },
          provingTest: { type: 'string' },
          description: { type: 'string' },
          specItems: { type: 'array', items: { type: 'integer' } },
        },
      },
    },
  },
}

const S_TASK_RESULT = {
  type: 'object',
  required: ['id', 'status', 'filesChanged', 'summary'],
  properties: {
    id: { type: 'string' },
    status: { type: 'string', enum: ['green', 'red', 'blocked'] },
    filesChanged: { type: 'array', items: { type: 'string' } },
    provingTest: { type: 'string' },
    summary: { type: 'string' },
    notes: { type: 'string', description: 'anything the integrator must know to merge' },
  },
}

const S_GATE = {
  type: 'object',
  required: ['green', 'unitTest', 'lint'],
  properties: {
    green: { type: 'boolean', description: 'true only if unit tests AND lint pass (classified local-environment failures count as pass)' },
    unitTest: { type: 'string', enum: ['pass', 'fail'] },
    lint: { type: 'string', enum: ['pass', 'fail'] },
    failureOutput: { type: 'string', description: 'the decisive failing output, trimmed — empty when green' },
    envFailures: { type: 'array', items: { type: 'string' }, description: 'tests failing for local-environment reasons, with the concrete reason' },
    filesChanged: { type: 'array', items: { type: 'string' } },
  },
}

const S_CHECKS = {
  type: 'object',
  required: ['checks'],
  properties: {
    expectation: { type: 'string', description: 'the verify-lead\'s own pass/fail expectation, formed BEFORE reading IMPLEMENTATION.md' },
    checks: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'lens', 'focus'],
        properties: {
          id: { type: 'string' },
          lens: { type: 'string' },
          focus: { type: 'string', description: 'exactly what this verifier must try to break' },
          specItem: { type: 'integer' },
          files: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
}

const S_FINDINGS = {
  type: 'object',
  required: ['checkId', 'findings'],
  properties: {
    checkId: { type: 'string' },
    attempts: { type: 'array', items: { type: 'string' }, description: 'attacks tried that the code survived' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['symbol', 'claim', 'severity'],
        properties: {
          symbol: { type: 'string' },
          claim: { type: 'string' },
          severity: { type: 'string', enum: ['blocker', 'note'] },
          reproTest: { type: 'string', description: 'path::test of a repro written under <runDir>/repro/ that FAILS today. Required for severity=blocker.' },
          specItem: { type: 'integer' },
        },
      },
    },
  },
}

const S_REFUTE = {
  type: 'object',
  required: ['refuted', 'reason'],
  properties: {
    refuted: { type: 'boolean', description: 'true if the finding does not hold. Default to true when uncertain.' },
    reason: { type: 'string' },
    reproConfirmed: { type: 'boolean', description: 'true only if you ran the repro test yourself and saw it fail for the claimed reason' },
  },
}

const S_INTEGRATION = {
  type: 'object',
  required: ['green', 'selected'],
  properties: {
    green: { type: 'boolean' },
    selected: { type: 'array', items: { type: 'string' } },
    why: { type: 'string' },
    result: { type: 'string' },
    failureOutput: { type: 'string' },
    envFailures: { type: 'array', items: { type: 'string' } },
  },
}

const S_REPORT = {
  type: 'object',
  required: ['reportPath', 'prBodyPath', 'title'],
  properties: {
    reportPath: { type: 'string' }, prBodyPath: { type: 'string' },
    title: { type: 'string' }, opened: { type: 'boolean' },
  },
}

// ---------------------------------------------------------------------------
// Shared prompt fragments
// ---------------------------------------------------------------------------

let ctx = null // filled by Bootstrap; every later prompt reads from it

function mailbox() {
  return [
    'The mailbox (all paths absolute, under the run dir ' + ctx.runDir + '):',
    '  GOAL.md            frozen mission — READ ONLY, it never grows',
    '  PLAN.md            the plan and the work breakdown',
    '  IMPLEMENTATION.md  what was actually built',
    '  VERDICT.md         the verify side\'s decision + blockers',
    '  HISTORY.md         append-only change history, written by BOTH sides',
    '  LOG.md             append-only flight recorder, one row per event',
    '  STATE.md           loop metadata',
    '  backlog.md         out-of-scope discoveries go here and nowhere else',
  ].join('\n')
}

function rules() {
  return ctx.rulesChecklist
    ? '## Repo agent rules — MANDATORY, checked in every verdict\n' + ctx.rulesChecklist
    : '## Repo agent rules\n(none resolved — the config\'s agent_rules_file was empty)'
}

function goalBlock() {
  return '## Frozen GOAL / SPEC (the only definition of done — it does not grow)\n' + GOAL_TEXT
}

// The command that runs ONE named test (a repro, or a selected integration test) rather than the
// whole suite. Everything here comes from the target repo's config — the graph must never assume a
// language. `commands.pytest` is the legacy name for this key; `commands.repro_test` is the neutral
// one. Falling back to the full unit-test command is always safe, just slower.
function reproCmd() {
  return CMD.reproTest || CMD.pytest || CMD.unitTest || 'the repo\'s configured test command'
}

function logRule(actor, phaseName) {
  return 'Before you finish, append ONE row to ' + ctx.runDir + '/LOG.md: ' +
    '`| $(date -u +"%Y-%m-%d %H:%M") | ' + phaseName + ' | ' + actor + ' | <what you did / what you decided> |`. ' +
    'Never rewrite existing rows.'
}

function fanoutRule(scratchFile) {
  return 'You run IN PARALLEL with sibling agents. Write ONLY to your own files and to ' +
    scratchFile + '. Do NOT touch LOG.md, HISTORY.md, PLAN.md, IMPLEMENTATION.md, VERDICT.md or ' +
    'STATE.md — your lead merges your result into them.'
}

// ---------------------------------------------------------------------------
// Phase: Bootstrap
// ---------------------------------------------------------------------------

phase('Bootstrap')
log('Resolving pr-loop config and seeding the run directory')

const boot = await agent([
  'You are the BOOTSTRAP node of the pr-graph pipeline. You set up the run and write nothing else.',
  '',
  '## 1. Locate the skill and the interpreter',
  'Run exactly this in one Bash call and capture what it prints:',
  '```bash',
  'PY="$(command -v python3 || command -v python)"',
  'SKILL_DIR="${CLAUDE_PLUGIN_ROOT:+$CLAUDE_PLUGIN_ROOT/skills/pr-loop}"',
  'if [ ! -f "$SKILL_DIR/SKILL.md" ]; then',
  '  SKILL_DIR="$(ls -dt \\',
  '    "$PR_LOOP_SKILL_DIR" \\',
  '    "$HOME"/.claude/plugins/cache/*/pr-loop/*/skills/pr-loop \\',
  '    "$HOME"/.claude/plugins/marketplaces/*/skills/pr-loop \\',
  '    "$HOME"/.claude/plugins/marketplaces/*/*/skills/pr-loop \\',
  '    2>/dev/null | head -1)"',
  'fi',
  '[ -f "$SKILL_DIR/SKILL.md" ] || { echo "pr-loop: could not locate the skill dir" >&2; exit 1; }',
  'echo "SKILL_DIR=$SKILL_DIR"; echo "PY=$PY"',
  '```',
  'If that fails, return ok=false with the error and stop. Substitute the printed literals into',
  'every later command — a new Bash call does not remember shell variables.',
  '',
  '## 2. Read the config',
  'Run `"$PY" "$SKILL_DIR/scripts/_config.py"` and read: commands.unit_test, commands.lint,',
  'commands.format, commands.repro_test (fall back to commands.pytest \u2014 the command that runs ONE',
  'named test rather than the whole suite), commands.integration_env, integration_preflight,',
  'paths.src_root, paths.package_prefix, product_name, agent_rules_file.',
  '',
  '## 3. Seed the run directory',
  'Run `"$PY" "$SKILL_DIR/scripts/init_run.py" <run-id>` with run-id = ' +
    (ISSUE ? '`' + ISSUE + '-' + (STAMP || 'run') + '`' : '`' + (STAMP || 'task-run') + '`') + '.',
  'It prints the absolute run dir. That directory is LOCAL ONLY — init_run.py adds it to',
  '.git/info/exclude. Never `git add` anything inside it.',
  '',
  '## 4. Freeze the GOAL',
  'Write this GOAL verbatim into <runDir>/GOAL.md, keeping the template\'s headings',
  '(acceptance criteria / regression constraints / out of scope):',
  '<<<GOAL',
  GOAL_TEXT,
  'GOAL',
  ISSUE ? 'Record the issue/source: ' + ISSUE : '',
  '',
  '## 5. Distill the agent rules',
  'Read the file named by `agent_rules_file` IN FULL. If it is missing or unreadable, return',
  'ok=false and say so — this is a hard gate. Distill it into a NUMBERED compliance checklist',
  'and write it to <runDir>/agents_rules.md. Return the checklist verbatim in `rulesChecklist`;',
  'every later node embeds it.',
  '',
  '## 6. Branch',
  'Ensure a feature branch is checked out (never the default branch). ' +
    (BRANCH_HINT ? 'Prefer the name `' + BRANCH_HINT + '`.' : 'Derive a descriptive name from the GOAL.') +
    ' Return the branch actually checked out.',
  '',
  '## 7. Seed HISTORY.md and STATE.md',
  'Create <runDir>/HISTORY.md with the heading `# HISTORY` and this table header:',
  '`| Time (UTC) | Iter | Side | Change | Evidence |` followed by the separator row.',
  'Both the implement side and the verify side append to it every iteration.',
  'Update STATE.md: phase=bootstrap, iteration=0, branch, and the resolved commands.',
  '',
  'Then return the structured result. Do not implement anything.',
].filter(Boolean).join('\n'), leadOpts('bootstrap', 'Bootstrap', S_BOOTSTRAP, 'bootstrap'))

if (!boot || boot.ok === false) {
  return { error: 'bootstrap failed: ' + ((boot && boot.error) || 'the bootstrap agent returned no result'), stage: 'Bootstrap' }
}
ctx = boot
const CMD = boot.commands || {}
log('Run dir: ' + ctx.runDir + ' · branch: ' + ctx.branch)

// ---------------------------------------------------------------------------
// Phase: Plan
// ---------------------------------------------------------------------------

phase('Plan')

const plan = await agent([
  'You are the PLANNER of the pr-graph pipeline. You plan; you never write production code.',
  '',
  mailbox(),
  '',
  goalBlock(),
  '',
  rules(),
  '',
  '## Your job',
  '1. Read ' + ctx.runDir + '/GOAL.md and explore the repo enough to know exactly which files change.',
  '2. Write ' + ctx.runDir + '/PLAN.md: the approach (2-5 sentences), a work-breakdown table, and risks.',
  '3. Break the work into INDEPENDENT tasks. Two tasks must never list the same file — the',
  '   implementers run in parallel in ONE working tree, so overlapping file ownership corrupts',
  '   the diff. Prefer fewer, well-separated tasks over many entangled ones. Hard cap: ' + MAX_IMPLEMENTERS + '.',
  '4. Every task names a proving test (TDD: the test comes first). A task with no observable',
  '   proving test is not a task — fold it into one that has one.',
  '5. Anything outside the GOAL goes to ' + ctx.runDir + '/backlog.md as a one-liner. Never into the plan.',
  '',
  logRule('planner', 'Plan'),
  '',
  'Return the approach, the risks, and the task list.',
].join('\n'), leadOpts('planner', 'Plan', S_PLAN, 'planner'))

if (!plan || !Array.isArray(plan.tasks) || !plan.tasks.length) {
  return { error: 'the planner produced no work breakdown', stage: 'Plan', runDir: ctx.runDir }
}
log(plan.tasks.length + ' independent tasks planned')

// ---------------------------------------------------------------------------
// The implement <-> verify loop. The script owns the control flow.
// ---------------------------------------------------------------------------

const historyOfRounds = []
let iteration = 0
let blockers = []            // surviving, refutation-tested blockers from the previous round
let gateFailure = ''         // deterministic-gate failure fed back into the next round
let decision = 'ITERATE'
let lastSignature = ''
let tasks = plan.tasks.slice(0, MAX_IMPLEMENTERS)

while (iteration < MAX_ITERATIONS) {
  iteration++
  const iterLabel = '#' + iteration

  // --- Implement: lead dispatches, sonnet implementers execute in parallel ---
  phase('Implement')
  log('Iteration ' + iteration + '/' + MAX_ITERATIONS + ' — dispatching implementers')

  const dispatch = await agent([
    'You are the IMPLEMENT-LEAD for iteration ' + iteration + ' of the pr-graph pipeline.',
    'You dispatch work; you do NOT write production code yourself.',
    '',
    mailbox(),
    '',
    goalBlock(),
    '',
    rules(),
    '',
    '## Current plan (from PLAN.md)',
    JSON.stringify(tasks, null, 2),
    '',
    iteration === 1
      ? '## This is the first iteration — dispatch the plan as written unless exploration shows a task is not actually independent.'
      : [
          '## This is a REPAIR iteration. Fix ONLY what is listed below; do not widen scope.',
          gateFailure ? '### The deterministic gate is RED. Decisive output:\n```\n' + gateFailure + '\n```' : '',
          blockers.length
            ? '### Verifier blockers that survived adversarial refutation (each has a failing repro test — make it green WITHOUT weakening it):\n' +
              blockers.map(function (b) {
                return '- [' + b.symbol + '] ' + b.claim + '\n  repro: ' + (b.reproTest || '(none)') + (b.specItem ? '\n  spec item: #' + b.specItem : '')
              }).join('\n')
            : '',
        ].filter(Boolean).join('\n\n'),
    '',
    '## Your job',
    '1. Read ' + ctx.runDir + '/GOAL.md, PLAN.md and (from iteration 2 on) VERDICT.md.',
    '2. Produce the task set for THIS iteration. Rules:',
    '   - Tasks must own DISJOINT files. Never assign the same file to two tasks.',
    '   - On a repair iteration, one task per blocker cluster; do not re-dispatch finished work.',
    '   - Hard cap ' + MAX_IMPLEMENTERS + ' tasks.',
    '   - Each task gets a proving test that is RED now and must be GREEN after.',
    '3. Update ' + ctx.runDir + '/PLAN.md with this iteration\'s breakdown (append a new section,',
    '   do not delete earlier iterations).',
    '4. Append one row to ' + ctx.runDir + '/HISTORY.md: Side=implement, Iter=' + iteration + ',',
    '   Change=what this round will change, Evidence=the proving tests.',
    '',
    logRule('implement-lead', 'Implement'),
    '',
    'Return the dispatch list.',
  ].filter(Boolean).join('\n'), leadOpts('implement-lead' + iterLabel, 'Implement', S_PLAN, 'implementLead'))

  // If the lead dies, iteration 1 can safely fall back to the planner's breakdown. A repair
  // round cannot: re-dispatching the whole original plan would redo finished work and churn
  // files nobody asked to touch. Stop instead.
  const dispatched = dispatch && Array.isArray(dispatch.tasks) && dispatch.tasks.length ? dispatch.tasks : null
  if (!dispatched && iteration > 1) {
    decision = 'BLOCKED'
    historyOfRounds.push({ iteration: iteration, outcome: 'implement-lead produced no dispatch on a repair round' })
    log('The implement-lead returned no dispatch on a repair round — stopping instead of replaying the plan')
    break
  }
  const round = (dispatched || tasks).slice(0, MAX_IMPLEMENTERS)

  const results = (await parallel(round.map(function (t) {
    return function () {
      return agent([
        'You are an IMPLEMENTER. You execute exactly ONE task and nothing else.',
        '',
        '## Your task (' + t.id + ') — ' + t.title,
        t.description,
        '',
        '- Files you own EXCLUSIVELY: ' + (t.files || []).join(', '),
        '- Proving test that must end GREEN: ' + t.provingTest,
        (t.specItems && t.specItems.length ? '- SPEC items: ' + t.specItems.join(', ') : ''),
        '',
        goalBlock(),
        '(context only — implement your task, nothing else from the SPEC)',
        '',
        rules(),
        '',
        '## Rules',
        '1. Edit ONLY the files you own. If your task genuinely needs another file, STOP and return',
        '   status=blocked naming that file — do not silently widen scope. A sibling agent may be',
        '   editing it right now.',
        '2. TDD: write or complete the proving test first, then make the minimal change that turns',
        '   it green. Match the surrounding code style.',
        '3. Never delete or weaken an existing test, and never weaken a repro test under ' + ctx.runDir + '/repro/.',
        '4. Never add lint/type suppressions (# noqa, # type: ignore, eslint-disable) or config-level ignores.',
        '5. Run your proving test with `' + (CMD.unitTest || 'make test') + '` scoped to it before finishing.',
        '',
        '## Write your result to ' + ctx.runDir + '/impl/' + t.id + '.md',
        '(create the impl/ directory if needed): what you changed, why, and the proving-test output.',
        fanoutRule(ctx.runDir + '/impl/' + t.id + '.md'),
        '',
        'Then return the structured result.',
      ].filter(Boolean).join('\n'), { label: 'impl:' + t.id, phase: 'Implement', model: IMPLEMENTER_MODEL, schema: S_TASK_RESULT })
    }
  }))).filter(Boolean)

  const blocked = results.filter(function (r) { return r.status === 'blocked' })
  log(results.filter(function (r) { return r.status === 'green' }).length + '/' + round.length +
      ' implementer tasks green' + (blocked.length ? ' · ' + blocked.length + ' blocked on out-of-scope files' : ''))

  // --- Gate: integrator merges and runs the deterministic checks (0 verifier tokens) ---
  phase('Gate')

  const gate = await agent([
    'You are the INTEGRATOR for iteration ' + iteration + '. You merge the implementers\' work,',
    'write the implementation document, and run the deterministic gate.',
    '',
    mailbox(),
    '',
    '## Implementer results',
    JSON.stringify(results, null, 2),
    blocked.length
      ? '\n' + blocked.length + ' task(s) reported BLOCKED on files outside their scope. Make those' +
        ' changes yourself now — they are small by construction — or record them for the next round.'
      : '',
    '',
    goalBlock(),
    '',
    rules(),
    '',
    '## Your job',
    '1. Read every ' + ctx.runDir + '/impl/*.md written this iteration.',
    '2. Merge them into ' + ctx.runDir + '/IMPLEMENTATION.md — one coherent document, not a pile of',
    '   fragments: what changed per file/symbol, which SPEC item each change serves, and the',
    '   proving test for each. Append a new `## Iteration ' + iteration + '` section; keep earlier ones.',
    '3. Run the deterministic gate, in this order, from the repo root:',
    '   - `' + (CMD.unitTest || 'make test') + '`',
    '   - `' + (CMD.lint || 'make lint') + '`',
    '   Fix trivial breakage yourself (imports, formatting, a mis-merged hunk). Anything that needs',
    '   a real design decision is NOT yours to fix — report it as failureOutput and let the loop',
    '   dispatch it next round.',
    '4. Test-execution policy: a failure counts as PASSING only if its root cause is the local',
    '   environment (missing cloud auth, no service/DB available, missing optional dependency, no',
    '   network, unpinned timezone/locale) and you can point at the concrete evidence in the output.',
    '   An assertion failure, an exception from the changed code, or a lint/type error is REAL.',
    '   When in doubt it is REAL. List every environment-classified failure with its reason.',
    '5. Append one row to ' + ctx.runDir + '/HISTORY.md: Side=implement, Iter=' + iteration + ',',
    '   Change=what actually landed, Evidence=gate result. Update STATE.md (phase, iteration, branch).',
    '6. Verify `git status --porcelain` shows NO paths inside the run dir. Never stage run artifacts.',
    '',
    logRule('integrator', 'Gate'),
    '',
    'Return the gate result. `green` is true ONLY if unit tests and lint both pass under rule 4.',
  ].filter(Boolean).join('\n'), leadOpts('integrate' + iterLabel, 'Gate', S_GATE, 'integrator'))

  if (!gate) {
    decision = 'BLOCKED'
    historyOfRounds.push({ iteration: iteration, outcome: 'integrator agent produced no result' })
    break
  }

  if (!gate.green) {
    // Never spend verifier tokens on code that fails the deterministic gate.
    gateFailure = gate.failureOutput || 'unit tests or lint are red (no output captured)'
    blockers = []
    historyOfRounds.push({
      iteration: iteration,
      outcome: 'gate RED',
      tasks: round.map(function (t) { return { id: t.id, title: t.title, files: t.files || [], provingTest: t.provingTest } }),
      implementers: results.map(function (r) { return { id: r.id, status: r.status, filesChanged: r.filesChanged || [] } }),
      gate: { unitTest: gate.unitTest, lint: gate.lint, envFailures: gate.envFailures || [], failureOutput: gateFailure },
      checks: [],
      findings: [],
      checkCount: 0,
      candidates: 0,
      survivingBlockers: 0,
      refuted: 0,
      note: 'Verification was skipped: no verifier tokens are spent on code that fails the deterministic gate.',
    })
    log('Deterministic gate RED — skipping verification, looping back to implement')
    continue
  }
  gateFailure = ''
  log('Deterministic gate GREEN — starting adversarial verification')

  // --- Verify: lead derives checks, sonnet verifiers find, sonnet refuters attack ---
  phase('Verify')

  const checkPlan = await agent([
    'You are the VERIFY-LEAD for iteration ' + iteration + '. You are an adversary of this diff,',
    'not its editor. You NEVER modify production code.',
    '',
    '## Anti-anchoring rule — obey the order',
    '1. Read ' + ctx.runDir + '/GOAL.md and ' + ctx.runDir + '/PLAN.md.',
    '2. Read the diff (`git diff ' + (A.baseRef || 'origin/HEAD') + '...HEAD` or `git diff` for uncommitted work)',
    '   and run the tests yourself. Form YOUR OWN pass/fail expectation per SPEC item.',
    '3. ONLY THEN read ' + ctx.runDir + '/IMPLEMENTATION.md, to reconcile against what you already concluded.',
    'Record that expectation in `expectation` before you look at the implementation document.',
    '',
    mailbox(),
    '',
    goalBlock(),
    '',
    rules(),
    '',
    '## Your job',
    'Derive the check list for this iteration — one check per independent thing that could be wrong.',
    'Cover at minimum these lenses: ' + LENSES.join(', ') + '.',
    'Every SPEC item must be covered by at least one check. Each check names the exact files and the',
    'exact failure mode its verifier must try to produce. Checks are dispatched to independent',
    'agents that share no context, so each `focus` must stand alone.',
    '',
    '## Scope lock',
    'Checks may target ONLY the changed files and their direct (1-hop) neighbours. Run',
    '`"' + ctx.py + '" "' + ctx.skillDir + '/scripts/build_graph.py" --out "' + ctx.runDir + '/graph.json"`',
    'and use it to find those neighbours. Concerns about unchanged, out-of-scope code go to',
    ctx.runDir + '/backlog.md as one-liners — never into a check.',
    '',
    'Append one row to ' + ctx.runDir + '/HISTORY.md: Side=verify, Iter=' + iteration + ',',
    'Change=what you are about to check, Evidence=your independent expectation.',
    '',
    logRule('verify-lead', 'Verify'),
    '',
    'Return the checks.',
  ].join('\n'), leadOpts('verify-lead' + iterLabel, 'Verify', S_CHECKS, 'verifyLead'))

  const checks = (checkPlan && Array.isArray(checkPlan.checks) ? checkPlan.checks : []).slice(0, 24)
  if (!checks.length) {
    decision = 'BLOCKED'
    historyOfRounds.push({ iteration: iteration, outcome: 'verify-lead produced no checks' })
    break
  }
  log(checks.length + ' checks dispatched to sonnet verifiers')

  // pipeline(): each check's findings go straight into refutation as soon as that
  // check finishes — no barrier waiting for the slowest lens.
  const perCheck = await pipeline(
    checks,
    function (check) {
      return agent([
        'You are a VERIFIER. Your single job is to BREAK the code along one lens. You never edit',
        'production code. A concern you cannot make fail is a note, not a blocker.',
        '',
        '## Your check (' + check.id + ') — lens: ' + check.lens,
        check.focus,
        (check.files && check.files.length ? '\nFiles in scope: ' + check.files.join(', ') : ''),
        (check.specItem ? 'SPEC item: #' + check.specItem : ''),
        '',
        goalBlock(),
        '',
        rules(),
        '',
        '## The falsification gate — your prime directive',
        'A finding may have severity=blocker ONLY if you write a concrete test that FAILS TODAY under',
        ctx.runDir + '/repro/ (name it after this check, and use this repo\'s own test file naming and',
        'extension — match the existing tests, do not assume a language), runnable with',
        '`' + reproCmd() + '`, or produce an exact reproducing input; and you have RUN it and seen it',
        'fail for your stated reason. Report the runnable identifier in reproTest. If you cannot make',
        'the code fail, the finding is severity=note. Notes never block. Opinions do not accumulate;',
        'only red tests do.',
        '',
        '## Also record what survived',
        'List every attack you tried that the code withstood in `attempts`. A verifier that reports',
        'no attempts has not done its job.',
        '',
        '## Scope lock',
        'Read only the changed files, their 1-hop neighbours (see ' + ctx.runDir + '/graph.json) and the',
        'tests covering them. Out-of-scope concerns go to ' + ctx.runDir + '/backlog.md as one-liners.',
        '',
        'Write your reasoning to ' + ctx.runDir + '/verify/' + check.id + '.md.',
        fanoutRule(ctx.runDir + '/verify/' + check.id + '.md'),
        '',
        'Then return the structured findings.',
      ].filter(Boolean).join('\n'), { label: 'verify:' + check.id, phase: 'Verify', model: VERIFIER_MODEL, schema: S_FINDINGS })
    },
    // Stage 2: every candidate blocker faces N independent refuters. Disagreement
    // between the verifier and its refuters is resolved by majority, in the script.
    function (found, check) {
      if (!found || !Array.isArray(found.findings)) return []
      const candidates = found.findings.filter(function (f) { return f.severity === 'blocker' })
      if (!candidates.length) return []
      return parallel(candidates.map(function (f, fi) {
        return function () {
          return parallel(range(REFUTERS).map(function (k) {
            return function () {
              return agent([
                'You are a REFUTER (independent attempt ' + (k + 1) + ' of ' + REFUTERS + ').',
                'Another agent claims the code under review is broken. Your job is to REFUTE that claim.',
                '',
                '## The claim',
                'Symbol: ' + f.symbol,
                'Claim: ' + f.claim,
                'Claimed repro: ' + (f.reproTest || '(none supplied)'),
                (f.specItem ? 'Claimed SPEC item: #' + f.specItem : ''),
                '',
                goalBlock(),
                '',
                '## How to refute',
                '1. Run the claimed repro test yourself (`' + reproCmd() + ' ' + (f.reproTest || '') + '`).',
                '   If it does not exist, does not run, or passes, the claim is REFUTED.',
                '   If it fails for a DIFFERENT reason than claimed, the claim is REFUTED.',
                '2. Read the code and decide whether the failure is a real defect against the frozen',
                '   SPEC above, or a test asserting behaviour the SPEC never promised (out of scope,',
                '   pre-existing, or a misreading). Scope creep dressed as a bug is REFUTED.',
                '3. Set reproConfirmed=true ONLY if you personally ran the repro and watched it fail',
                '   for the claimed reason.',
                '',
                'Default to refuted=true when uncertain — a blocker that survives must be beyond doubt.',
                'You never edit production code and never write to the mailbox.',
              ].filter(Boolean).join('\n'), {
                label: 'refute:' + check.id + '/' + fi + '/' + (k + 1),
                phase: 'Verify',
                model: VERIFIER_MODEL,
                schema: S_REFUTE,
              })
            }
          })).then(function (votes) {
            const cast = votes.filter(Boolean)
            const survives = cast.length > 0 &&
              cast.filter(function (v) { return !v.refuted }).length > cast.length / 2 &&
              cast.some(function (v) { return v.reproConfirmed })
            return {
              symbol: f.symbol, claim: f.claim, reproTest: f.reproTest, specItem: f.specItem,
              checkId: check.id, lens: check.lens,
              votes: cast.length,
              refutedBy: cast.filter(function (v) { return v.refuted }).length,
              survives: survives,
              refutations: cast.filter(function (v) { return v.refuted }).map(function (v) { return v.reason }),
            }
          })
        }
      }))
    }
  )

  // Deterministic aggregation — the script decides, not an agent.
  const adjudicated = perCheck.filter(Boolean).flat().filter(Boolean)
  blockers = adjudicated.filter(function (b) { return b.survives })
  const dismissed = adjudicated.filter(function (b) { return !b.survives })

  log(adjudicated.length + ' candidate blockers · ' + blockers.length + ' survived refutation · ' +
      dismissed.length + ' refuted')

  const signature = blockers
    .map(function (b) { return b.symbol + '|' + b.claim })
    .sort()
    .join('||')

  // The full decision trace for this round. This is the ground truth of WHY the graph did what
  // it did — the reasoning that used to be visible in the session transcript and is now inside a
  // background run. The reporter copies it into graph_run.json verbatim; it never re-narrates it.
  historyOfRounds.push({
    iteration: iteration,
    outcome: blockers.length ? 'ITERATE' : 'SHIP',
    tasks: round.map(function (t) { return { id: t.id, title: t.title, files: t.files || [], provingTest: t.provingTest } }),
    implementers: results.map(function (r) { return { id: r.id, status: r.status, filesChanged: r.filesChanged || [] } }),
    gate: { unitTest: gate.unitTest, lint: gate.lint, envFailures: gate.envFailures || [] },
    checks: checks.map(function (c) { return { id: c.id, lens: c.lens, focus: c.focus, specItem: c.specItem } }),
    expectation: (checkPlan && checkPlan.expectation) || '',
    findings: adjudicated.map(function (b) {
      return {
        symbol: b.symbol, claim: b.claim, lens: b.lens, checkId: b.checkId,
        reproTest: b.reproTest || '', specItem: b.specItem,
        votes: b.votes, refutedBy: b.refutedBy, survived: b.survives,
        refutations: (b.refutations || []).filter(Boolean),
      }
    }),
    // Counts, so the value returned to the session stays readable at a glance without
    // anyone having to walk the arrays above.
    checkCount: checks.length,
    candidates: adjudicated.length,
    survivingBlockers: blockers.length,
    refuted: dismissed.length,
  })

  // The verify-lead owns VERDICT.md; the script owns the decision.
  await agent([
    'You are the VERIFY-LEAD closing out iteration ' + iteration + '. Record the verdict.',
    '',
    'The refutation quorum has already been computed. Do not re-adjudicate it — write it down.',
    '',
    '## Blockers that SURVIVED ' + REFUTERS + ' independent refutation attempts',
    blockers.length ? JSON.stringify(blockers, null, 2) : '(none)',
    '',
    '## Candidate findings that were REFUTED (record as notes, they never block)',
    dismissed.length ? JSON.stringify(dismissed, null, 2) : '(none)',
    '',
    '## Decision (already determined by the graph — write exactly this)',
    blockers.length
      ? (iteration >= MAX_ITERATIONS ? 'BLOCKED (iteration cap reached with blockers outstanding)' : 'ITERATE')
      : 'SHIP',
    '',
    '## Your job',
    '1. Write ' + ctx.runDir + '/VERDICT.md: the decision, why, the blocker table (symbol / claim /',
    '   repro test / spec item), the notes, and an agent-rules compliance table with ONE ROW PER',
    '   RULE in the checklist below (status pass/fail/n\\/a + evidence). A verdict missing the',
    '   compliance table is invalid.',
    '2. Write the machine-readable verdict to ' + ctx.runDir + '/verdict_iter' + iteration + '.json with keys:',
    '   iteration, decision, spec_items[], blockers[], notes[], agents_md_compliance[],',
    '   adversarial_attempts[], change_cards[], concept_primer[], converged.',
    '   change_cards: one per changed class/function — symbol, kind, status, what, why, impact, verdict.',
    '   concept_primer: one per third-party API the diff uses — api, what, why_used, doc_url',
    '   (from your own knowledge; no web fetching).',
    '3. Every surviving blocker\'s repro test must be moved into the permanent test suite so it can',
    '   never be re-found later. Commit it with the change.',
    '4. Append one row to ' + ctx.runDir + '/HISTORY.md: Side=verify, Iter=' + iteration + ',',
    '   Change=the decision, Evidence=surviving blockers / refuted candidates.',
    '',
    rules(),
    '',
    logRule('verify-lead', 'Verify'),
    '',
    'Return one line: the decision.',
  ].join('\n'), (function () {
    const o = { label: 'verdict' + iterLabel, phase: 'Verify' }
    if (MODELS.verifyLead) o.model = MODELS.verifyLead
    return o
  })())

  if (!blockers.length) {
    decision = 'SHIP'
    break
  }

  // Thrash guard: two identical surviving blocker sets in a row means the loop is
  // not converging, and another implement round will not help.
  if (signature && signature === lastSignature) {
    decision = 'BLOCKED'
    log('Identical blocker set two iterations running — escalating to BLOCKED')
    break
  }
  lastSignature = signature
  tasks = plan.tasks
  decision = iteration >= MAX_ITERATIONS ? 'BLOCKED' : 'ITERATE'
}

if (decision === 'ITERATE') decision = 'BLOCKED'  // ran out of iterations

// ---------------------------------------------------------------------------
// Phase: Integration — once, only after SHIP, never inside the loop
// ---------------------------------------------------------------------------

let integration = null
if (decision === 'SHIP' && !SKIP_INTEGRATION) {
  phase('Integration')
  integration = await agent([
    'You are the INTEGRATION GATE. This runs once, after the loop converged. You do not review code.',
    '',
    '1. Preflight: `bash "' + ctx.skillDir + '/scripts/preflight.sh" "' + (CMD.integrationPreflight || '') + '"`.',
    '   An empty preflight is a clean skip. A cloud login may open a browser — that is expected.',
    '2. Select the subset: `"' + ctx.py + '" "' + ctx.skillDir + '/scripts/select_integration_tests.py"`.',
    '   That is the set of integration tests whose files import the changed modules or reference the',
    '   changed symbols. Do NOT run the full integration suite.',
    '3. Run the subset with `' + (CMD.integrationEnv || '') + ' ' + reproCmd() + ' <selected>`.',
    '4. Same test-execution policy as the gate: only a failure whose root cause is demonstrably the',
    '   local environment counts as passing, and each one is listed with its concrete reason.',
    '   A real failure is a real failure.',
    '5. Append one row to ' + ctx.runDir + '/HISTORY.md (Side=verify, Iter=integration) and',
    '   ' + logRule('integration', 'Integration'),
    '',
    'Return the result.',
  ].join('\n'), leadOpts('integration', 'Integration', S_INTEGRATION, 'integrator'))

  if (integration && !integration.green) {
    log('Integration gate RED — one repair pass')
    phase('Implement')
    await agent([
      'You are the INTEGRATION REPAIR node. Exactly one pass, minimal diff.',
      '',
      'The selected integration subset failed AFTER the unit gate and verification were green:',
      '```',
      integration.failureOutput || integration.result || '(no output captured)',
      '```',
      '',
      goalBlock(),
      '',
      rules(),
      '',
      'Fix the cause, then re-run ONLY the failed tests with',
      '`' + (CMD.integrationEnv || '') + ' ' + reproCmd() + ' <failed tests>`.',
      'Do not weaken a test to get green. Do not widen scope. Append what you changed to',
      ctx.runDir + '/IMPLEMENTATION.md and one row to ' + ctx.runDir + '/HISTORY.md (Side=implement,',
      'Iter=integration-repair). ' + logRule('integration-repair', 'Integration'),
    ].join('\n'), (function () {
      const o = { label: 'integration-repair', phase: 'Implement' }
      if (MODELS.integrator) o.model = MODELS.integrator
      return o
    })())

    integration = await agent(
      'Re-run the integration subset ' + JSON.stringify(integration.selected || []) + ' with ' +
      '`' + (CMD.integrationEnv || '') + ' ' + reproCmd() + '` and report the result. ' +
      'Classify local-environment failures per the pr-loop test-execution policy, listing the ' +
      'concrete environment reason for each. Do not fix anything — just report.',
      leadOpts('integration-recheck', 'Integration', S_INTEGRATION, 'integrator')
    )
    if (integration && !integration.green) decision = 'BLOCKED'
  }
}

// ---------------------------------------------------------------------------
// Phase: Report — always runs, so a BLOCKED run is just as auditable as a SHIP
// ---------------------------------------------------------------------------

phase('Report')

const report = await agent([
  'You are the REPORTER. You assemble the artifacts. You do not change production code.',
  '',
  mailbox(),
  '',
  '## THE DECISION TRACE — copy this to disk VERBATIM, do not re-narrate it',
  'This is the graph\'s own record of why the run went the way it did. It is ground truth: you did',
  'not observe these rounds and you cannot reconstruct them. Write the JSON object below to',
  ctx.runDir + '/graph_run.json EXACTLY as given — no summarising, no reordering, no "improving"',
  'the wording. The report renderer reads that file directly and turns it into the explainability',
  'page. If you paraphrase it, the page lies about what happened.',
  '',
  '```json',
  JSON.stringify({
    decision: decision,
    iterations: iteration,
    maxIterations: MAX_ITERATIONS,
    graphShape: { maxImplementers: MAX_IMPLEMENTERS, refuters: REFUTERS, lenses: LENSES },
    models: { implementer: IMPLEMENTER_MODEL, verifier: VERIFIER_MODEL },
    rounds: historyOfRounds,
    survivingBlockers: blockers.map(function (b) {
      return { symbol: b.symbol, claim: b.claim, reproTest: b.reproTest, lens: b.lens, votes: b.votes, refutedBy: b.refutedBy }
    }),
    integration: integration || (SKIP_INTEGRATION ? 'skipped by request' : 'not run — the loop did not reach SHIP'),
  }, null, 2),
  '```',
  '',
  goalBlock(),
  '',
  '## Your job',
  '1. Write ' + ctx.runDir + '/graph_run.json — the decision trace above, verbatim. Do this FIRST,',
  '   before anything else, and do not touch it again.',
  '2. `"' + ctx.py + '" "' + ctx.skillDir + '/scripts/build_graph.py" --out "' + ctx.runDir + '/graph.json"`',
  '   → the 1-hop impact graph.',
  '3. Assemble ' + ctx.runDir + '/report_data.json (schema in the header of render_report.py):',
  '   title, product, branch, mode ("graph"), ship_state (= the decision above), spec items with',
  '   their proving tests, change_cards and agents_md_compliance and adversarial_attempts merged',
  '   from every verdict_iter*.json, the concept primer, integration results, and the raw',
  '   unit-test and lint logs. Do NOT re-derive the iteration log — the renderer reads',
  '   graph_run.json for that.',
  '4. Concept primer: from the diff\'s imports, list ONLY the third-party APIs the change actually',
  '   uses. One line each — what it does, why this PR needs it, and a stable doc link from your own',
  '   knowledge. No web fetching.',
  '5. Draft the full PR description into ' + ctx.runDir + '/pr_body.md BEFORE rendering (the report',
  '   embeds it as an editable pane). Follow the repo\'s pr_template_file if the config names one,',
  '   else ' + ctx.skillDir + '/pr_template.example.md: summary, change-card table, the inlined',
  '   ```mermaid impact graph, ' + (ISSUE ? 'a `Resolves ' + ISSUE + '` line, ' : '') + 'and checked',
  '   test/doc boxes with a short prose note naming the decisive tests. Pick a title (conventional-',
  '   commit prefix, or a plain descriptive sentence).',
  '6. `"' + ctx.py + '" "' + ctx.skillDir + '/scripts/render_report.py" "' + ctx.runDir + '"' +
    (decision === 'SHIP' ? ' --open' : '') +
    (CMD.packagePrefix ? ' --package-prefix "' + CMD.packagePrefix + '"' : ''),
  decision === 'SHIP'
    ? '   → writes report.html and opens it in the browser, because the change is ready to ship.'
    : '   → writes report.html. Run that command EXACTLY as written — it deliberately omits the\n' +
      '     auto-open flag, because this run did not converge and must not present itself as ready.',
  '7. Set ' + ctx.runDir + '/STATE.md to phase=report, the final ship state, and the iteration count.',
  '8. Do NOT create the PR, do NOT push, do NOT commit anything from the run dir.',
  '',
  logRule('reporter', 'Report'),
  '',
  'Return the absolute paths.',
].filter(Boolean).join('\n'), leadOpts('reporter', 'Report', S_REPORT, 'reporter'))

return {
  decision: decision,
  runDir: ctx.runDir,
  branch: ctx.branch,
  iterations: iteration,
  maxIterations: MAX_ITERATIONS,
  rounds: historyOfRounds,
  blockers: blockers.map(function (b) {
    return { symbol: b.symbol, claim: b.claim, reproTest: b.reproTest, lens: b.lens, votes: b.votes, refutedBy: b.refutedBy }
  }),
  integration: integration,
  report: report,
  nextStep: decision === 'SHIP'
    ? 'Review report.html and pr_body.md, then ask /pr-loop to open the PR.'
    : 'The graph did not converge. Read VERDICT.md and HISTORY.md in the run dir — the surviving blockers each have a failing repro test.',
}
