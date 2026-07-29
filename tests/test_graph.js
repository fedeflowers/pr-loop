// Behavioural tests for the pr-graph agent graph.
//
// These drive workflows/pr-graph.js through the stubbed runtime in graph_harness.js
// and assert on the ORCHESTRATION: does it loop when the verifiers disagree, does it
// stop when they agree, does it refuse to spend verifier tokens on a red gate, does
// it escalate instead of thrashing, and are the fan-out roles actually on sonnet.
//
// Run: python3 tests/run_graph_tests.py

/* global parseWorkflow staticChecks runWorkflow */
/* exported runAllTests */

function runAllTests(SOURCE) {
  var results = []
  var queue = []

  function check(name, fn) {
    queue.push(function () {
      return Promise.resolve().then(fn).then(function () {
        results.push({ name: name, ok: true })
      }, function (e) {
        results.push({ name: name, ok: false, error: (e && e.message) || String(e), stack: e && e.stack })
      })
    })
  }

  function eq(actual, expected, what) {
    var a = JSON.stringify(actual)
    var b = JSON.stringify(expected)
    if (a !== b) throw new Error((what || 'value') + ': expected ' + b + ', got ' + a)
  }

  function assert(cond, msg) {
    if (!cond) throw new Error(msg)
  }

  function merge(a, b) {
    var out = {}
    var k
    for (k in a) if (Object.prototype.hasOwnProperty.call(a, k)) out[k] = a[k]
    for (k in b) if (Object.prototype.hasOwnProperty.call(b, k)) out[k] = b[k]
    return out
  }

  function labelled(trace, prefix) {
    return trace.agents.filter(function (a) { return a.label && a.label.indexOf(prefix) === 0 })
  }

  function byLabel(trace, label) {
    return trace.agents.filter(function (a) { return a.label === label })[0]
  }

  // --- fixtures -------------------------------------------------------------

  var BASE_ARGS = {
    goal: '1. The widget must round-trip through the cache.\n2. No regression in the legacy path.',
    issue: '#42',
    timestamp: '20260729-1200',
    maxIterations: 3,
    refuters: 2,
  }

  var BOOT = {
    ok: true,
    runDir: '/repo/.pr-loop/runs/42-20260729-1200',
    runId: '42-20260729-1200',
    skillDir: '/plugin/skills/pr-loop',
    py: '/usr/bin/python3',
    branch: 'fix/42-widget-cache',
    productName: 'demo',
    agentRulesFile: 'AGENTS.md',
    rulesChecklist: '1. No suppressions.\n2. A test for every change.',
    commands: { unitTest: 'make test', lint: 'make lint', pytest: 'pytest', integrationEnv: 'TZ=UTC', packagePrefix: 'demo.' },
  }

  var TASKS = {
    approach: 'Thread the cache key through the widget serializer.',
    risks: ['the legacy path shares the serializer'],
    tasks: [
      { id: 't1', title: 'cache key', files: ['src/cache.py'], provingTest: 'tests/test_cache.py::test_key', description: 'add the key', specItems: [1] },
      { id: 't2', title: 'legacy guard', files: ['src/legacy.py'], provingTest: 'tests/test_legacy.py::test_guard', description: 'guard it', specItems: [2] },
    ],
  }

  var BLOCKER = { symbol: 'cache.key', claim: 'collides on unicode keys', severity: 'blocker', reproTest: 'repro/c1_unicode.py::test_collision', specItem: 1, checkId: 'c1' }
  var OTHER_BLOCKER = { symbol: 'legacy.guard', claim: 'the guard is skipped when the flag is unset', severity: 'blocker', reproTest: 'repro/c2_flag.py::test_guard', specItem: 2, checkId: 'c2' }
  var NOTE = { symbol: 'cache.key', claim: 'the naming could be clearer', severity: 'note', checkId: 'c1' }

  /**
   * Scriptable agent responder.
   * plan[i] describes iteration i+1: { gate: 'green'|'red', findings: [...], refute: bool }
   */
  function responder(plan, overrides) {
    overrides = overrides || {}
    var iter = 0
    return function (call) {
      var label = call.label || ''
      if (Object.prototype.hasOwnProperty.call(overrides, label)) return overrides[label]
      var step = plan[iter - 1] || {}

      if (label === 'bootstrap') return overrides.boot || BOOT
      if (label === 'planner') return overrides.plan || TASKS
      if (label.indexOf('implement-lead') === 0) { iter++; return TASKS }
      if (label.indexOf('impl:') === 0) {
        return { id: label.slice(5), status: 'green', filesChanged: ['src/x.py'], provingTest: 'tests/t.py::t', summary: 'done' }
      }
      if (label.indexOf('integrate') === 0) {
        return step.gate === 'red'
          ? { green: false, unitTest: 'fail', lint: 'pass', failureOutput: 'AssertionError in test_key' }
          : { green: true, unitTest: 'pass', lint: 'pass', failureOutput: '' }
      }
      if (label.indexOf('verify-lead') === 0) {
        return {
          expectation: 'spec 1 should pass',
          checks: [
            { id: 'c1', lens: 'spec-coverage', focus: 'is spec item 1 proven', specItem: 1, files: ['src/cache.py'] },
            { id: 'c2', lens: 'security', focus: 'injection through the cache key', specItem: 1, files: ['src/cache.py'] },
          ],
        }
      }
      if (label.indexOf('verify:') === 0) {
        var id = label.slice(7)
        var findings = (step.findings || []).filter(function (f) { return (f.checkId || 'c1') === id })
        return { checkId: id, attempts: ['tried an empty key', 'tried a unicode key'], findings: findings }
      }
      if (label.indexOf('refute:') === 0) {
        return step.refute
          ? { refuted: true, reason: 'the repro asserts behaviour the SPEC never promised', reproConfirmed: false }
          : { refuted: false, reason: 'reproduced it exactly as claimed', reproConfirmed: true }
      }
      if (label.indexOf('verdict') === 0) return 'recorded'
      if (label === 'integration') return { green: true, selected: ['tests/integration/test_a.py'], why: 'imports src/cache.py', result: 'pass' }
      if (label === 'integration-recheck') return { green: true, selected: [], result: 'pass' }
      if (label === 'reporter') return { reportPath: BOOT.runDir + '/report.html', prBodyPath: BOOT.runDir + '/pr_body.md', title: 'fix: widget cache', opened: true }
      return 'ok'
    }
  }

  function run(args, respond, cap) {
    return runWorkflow(SOURCE, { args: args, respond: respond, concurrencyCap: cap })
  }

  // --- static contract ------------------------------------------------------

  check('meta is the first statement and a pure literal', function () {
    var meta = parseWorkflow(SOURCE).meta
    eq(meta.name, 'pr-graph', 'meta.name')
    assert(typeof meta.description === 'string' && meta.description.length > 0, 'meta.description is missing')
    assert(Array.isArray(meta.phases) && meta.phases.length === 7, 'expected 7 declared phases, got ' + (meta.phases || []).length)
  })

  check('the body obeys the runtime restrictions (no Date.now/Math.random/TS/require)', function () {
    eq(staticChecks(parseWorkflow(SOURCE).body), [], 'static problems')
  })

  check('every phase() call has a matching meta.phases entry', function () {
    var declared = parseWorkflow(SOURCE).meta.phases.map(function (p) { return p.title })
    return run(BASE_ARGS, responder([{ gate: 'green', findings: [] }])).then(function (t) {
      t.phases.forEach(function (used) {
        assert(declared.indexOf(used) !== -1, 'phase("' + used + '") has no meta.phases entry')
      })
      assert(t.phases.length >= 6, 'expected the run to walk at least 6 phases')
    })
  })

  // --- guards ---------------------------------------------------------------

  check('refuses to run without a frozen GOAL', function () {
    return run({}, responder([])).then(function (t) {
      assert(/requires args\.goal/.test(t.result.error), 'expected a goal error, got ' + JSON.stringify(t.result))
      eq(t.agents.length, 0, 'agents spawned')
    })
  })

  check('stops cleanly when bootstrap fails', function () {
    var boot = { ok: false, error: 'AGENTS.md not found', runDir: '', skillDir: '', py: '', branch: '', commands: {} }
    return run(BASE_ARGS, responder([], { boot: boot })).then(function (t) {
      eq(t.result.stage, 'Bootstrap', 'stage')
      assert(/AGENTS\.md not found/.test(t.result.error), 'the bootstrap error was not propagated')
      eq(t.agents.length, 1, 'agents spawned after a failed bootstrap')
    })
  })

  check('stops when the planner produces no work breakdown', function () {
    return run(BASE_ARGS, responder([], { plan: { approach: 'x', tasks: [] } })).then(function (t) {
      eq(t.result.stage, 'Plan', 'stage')
      eq(t.agents.length, 2, 'agents spawned')
    })
  })

  // --- the implement/verify loop -------------------------------------------

  check('verifiers agree on round 1 -> SHIP after one iteration', function () {
    return run(BASE_ARGS, responder([{ gate: 'green', findings: [] }])).then(function (t) {
      eq(t.result.decision, 'SHIP', 'decision')
      eq(t.result.iterations, 1, 'iterations')
      eq(t.result.blockers, [], 'blockers')
      eq(t.result.rounds.length, 1, 'rounds')
      eq(t.result.rounds[0].outcome, 'SHIP', 'round outcome')
    })
  })

  check('a surviving blocker loops the implementers again, then ships', function () {
    return run(BASE_ARGS, responder([
      { gate: 'green', findings: [BLOCKER], refute: false },  // round 1: the verifiers disagree
      { gate: 'green', findings: [] },                        // round 2: clean
    ])).then(function (t) {
      eq(t.result.decision, 'SHIP', 'decision')
      eq(t.result.iterations, 2, 'iterations')
      eq(t.result.rounds.map(function (r) { return r.outcome }), ['ITERATE', 'SHIP'], 'round outcomes')
      var leads = labelled(t, 'implement-lead')
      eq(leads.length, 2, 'implement-lead spawns')
      assert(/survived adversarial refutation/.test(leads[1].prompt), 'round 2 lead was not handed the blockers')
      assert(/collides on unicode keys/.test(leads[1].prompt), 'the blocker claim was not fed back')
      assert(/repro\/c1_unicode\.py::test_collision/.test(leads[1].prompt), 'the repro test was not fed back')
    })
  })

  check('a refuted finding does NOT loop — majority refutation dismisses it', function () {
    return run(BASE_ARGS, responder([{ gate: 'green', findings: [BLOCKER], refute: true }])).then(function (t) {
      eq(t.result.decision, 'SHIP', 'decision')
      eq(t.result.iterations, 1, 'iterations')
      eq(t.result.rounds[0].candidates, 1, 'candidates')
      eq(t.result.rounds[0].refuted, 1, 'refuted')
      eq(t.result.rounds[0].survivingBlockers, 0, 'surviving blockers')
    })
  })

  check('a note never blocks and never spawns refuters', function () {
    return run(BASE_ARGS, responder([{ gate: 'green', findings: [NOTE] }])).then(function (t) {
      eq(t.result.decision, 'SHIP', 'decision')
      eq(labelled(t, 'refute:').length, 0, 'refuters spawned for a note')
    })
  })

  check('a red deterministic gate skips verification entirely', function () {
    return run(BASE_ARGS, responder([
      { gate: 'red' },
      { gate: 'green', findings: [] },
    ])).then(function (t) {
      eq(t.result.decision, 'SHIP', 'decision')
      eq(t.result.iterations, 2, 'iterations')
      eq(t.result.rounds[0].outcome, 'gate RED', 'round 1 outcome')
      var firstVerify = -1
      var secondLead = -1
      t.agents.forEach(function (a, i) {
        if (firstVerify === -1 && a.label && a.label.indexOf('verify') === 0) firstVerify = i
        if (a.label === 'implement-lead#2') secondLead = i
      })
      assert(secondLead !== -1, 'the loop did not reach a second iteration')
      assert(firstVerify > secondLead, 'a verifier ran while the deterministic gate was red')
      assert(/AssertionError in test_key/.test(t.agents[secondLead].prompt), 'the gate failure was not fed back to the implementers')
    })
  })

  check('an identical blocker set two rounds running escalates to BLOCKED', function () {
    return run(BASE_ARGS, responder([
      { gate: 'green', findings: [BLOCKER], refute: false },
      { gate: 'green', findings: [BLOCKER], refute: false },
      { gate: 'green', findings: [] },   // never reached
    ])).then(function (t) {
      eq(t.result.decision, 'BLOCKED', 'decision')
      eq(t.result.iterations, 2, 'iterations (the thrash guard must fire before the cap)')
      assert(t.logs.some(function (l) { return /Identical blocker set/.test(l) }), 'no thrash-guard log emitted')
    })
  })

  check('distinct blockers every round exhaust the cap and end BLOCKED', function () {
    return run(BASE_ARGS, responder([
      { gate: 'green', findings: [BLOCKER], refute: false },
      { gate: 'green', findings: [OTHER_BLOCKER], refute: false },
      { gate: 'green', findings: [BLOCKER], refute: false },
    ])).then(function (t) {
      eq(t.result.decision, 'BLOCKED', 'decision')
      eq(t.result.iterations, 3, 'iterations')
      eq(t.result.blockers.length, 1, 'blockers surfaced to the caller')
      eq(t.result.blockers[0].symbol, 'cache.key', 'surfaced blocker')
    })
  })

  check('maxIterations is honoured', function () {
    return run(merge(BASE_ARGS, { maxIterations: 1 }), responder([{ gate: 'green', findings: [BLOCKER], refute: false }])).then(function (t) {
      eq(t.result.decision, 'BLOCKED', 'decision')
      eq(t.result.iterations, 1, 'iterations')
    })
  })

  // --- fan-out shape and models --------------------------------------------

  check('implementers, verifiers and refuters all run on sonnet; leads inherit', function () {
    return run(BASE_ARGS, responder([{ gate: 'green', findings: [BLOCKER], refute: true }])).then(function (t) {
      var fanout = t.agents.filter(function (a) { return /^(impl:|verify:|refute:)/.test(a.label || '') })
      assert(fanout.length > 0, 'no fan-out agents spawned')
      fanout.forEach(function (a) { eq(a.model, 'sonnet', 'model for ' + a.label) })
      var leads = ['bootstrap', 'planner', 'implement-lead#1', 'integrate#1', 'verify-lead#1', 'reporter']
      leads.forEach(function (label) {
        var a = byLabel(t, label)
        assert(a, 'missing lead node ' + label)
        eq(a.model, undefined, 'model for ' + label + ' (leads must inherit the session model)')
      })
    })
  })

  check('per-role model overrides are applied', function () {
    var args = merge(BASE_ARGS, { models: { implementer: 'haiku', verifier: 'opus', planner: 'opus' } })
    return run(args, responder([{ gate: 'green', findings: [] }])).then(function (t) {
      eq(byLabel(t, 'planner').model, 'opus', 'planner model')
      eq(labelled(t, 'impl:')[0].model, 'haiku', 'implementer model')
      eq(labelled(t, 'verify:')[0].model, 'opus', 'verifier model')
    })
  })

  check('one implementer per planned task, capped by maxImplementers', function () {
    var many = { approach: 'x', tasks: [] }
    for (var i = 0; i < 9; i++) {
      many.tasks.push({ id: 't' + i, title: 't', files: ['f' + i], provingTest: 'p', description: 'd' })
    }
    var base = responder([{ gate: 'green', findings: [] }])
    return run(merge(BASE_ARGS, { maxImplementers: 4 }), function (call) {
      if (call.label === 'planner' || (call.label || '').indexOf('implement-lead') === 0) return many
      return base(call)
    }).then(function (t) {
      eq(labelled(t, 'impl:').length, 4, 'implementers spawned')
    })
  })

  check('every candidate blocker gets `refuters` independent attempts', function () {
    return run(merge(BASE_ARGS, { refuters: 3 }), responder([{ gate: 'green', findings: [BLOCKER], refute: true }])).then(function (t) {
      eq(labelled(t, 'refute:').length, 3, 'refuter spawns')
    })
  })

  check('two candidate blockers are refuted independently', function () {
    return run(BASE_ARGS, responder([{ gate: 'green', findings: [BLOCKER, OTHER_BLOCKER], refute: true }])).then(function (t) {
      eq(labelled(t, 'refute:').length, 4, 'refuter spawns (2 blockers x 2 refuters)')
      eq(t.result.rounds[0].candidates, 2, 'candidates')
    })
  })

  check('fan-out agents are told not to touch the shared mailbox', function () {
    return run(BASE_ARGS, responder([{ gate: 'green', findings: [BLOCKER], refute: true }])).then(function (t) {
      var fanout = t.agents.filter(function (a) { return /^(impl:|verify:)/.test(a.label || '') })
      assert(fanout.length > 0, 'no fan-out agents to check')
      fanout.forEach(function (a) {
        assert(/Do NOT touch LOG\.md, HISTORY\.md/.test(a.prompt), a.label + ' may race on the shared mailbox')
      })
    })
  })

  // The plugin must stay repo-agnostic: every stack-specific string comes from the target
  // repo's .pr-loop/config.yaml, never from the graph.
  check('the graph assumes no language — a JS repo sees only its own commands', function () {
    var jsBoot = merge(BOOT, {
      commands: { unitTest: 'npm test', lint: 'npm run lint', reproTest: 'npx vitest run', integrationEnv: '' },
    })
    // A JS-shaped finding, so anything Python in a prompt came from the graph, not the fixture.
    var jsBlocker = merge(BLOCKER, { reproTest: 'repro/c1_unicode.test.ts::collides' })
    return run(BASE_ARGS, responder([{ gate: 'green', findings: [jsBlocker], refute: true }], { boot: jsBoot })).then(function (t) {
      var shouldBeStackFree = t.agents.filter(function (a) {
        return /^(impl:|verify:|refute:|integrate|integration)/.test(a.label || '')
      })
      assert(shouldBeStackFree.length > 0, 'no agents to check')
      shouldBeStackFree.forEach(function (a) {
        assert(!/pytest/.test(a.prompt), a.label + ' mentions pytest for a JS repo')
        assert(!/repro\/[^\s]*\.py/.test(a.prompt), a.label + ' hardcodes a .py repro file')
      })
      var v = labelled(t, 'verify:')[0]
      assert(/npx vitest run/.test(v.prompt), 'the configured repro command did not reach the verifier')
      assert(/this repo's own test file naming and/.test(v.prompt), 'the verifier is not told to match the repo')
      assert(/npm test/.test(byLabel(t, 'integrate#1').prompt), 'the configured unit-test command did not reach the gate')
    })
  })

  check('commands.pytest still works as the legacy name for repro_test', function () {
    var legacyBoot = merge(BOOT, {
      commands: { unitTest: 'make test', lint: 'make lint', pytest: '.venv/bin/pytest' },
    })
    return run(BASE_ARGS, responder([{ gate: 'green', findings: [BLOCKER], refute: true }], { boot: legacyBoot })).then(function (t) {
      assert(/\.venv\/bin\/pytest/.test(labelled(t, 'verify:')[0].prompt), 'the legacy commands.pytest was ignored')
      assert(/\.venv\/bin\/pytest/.test(labelled(t, 'refute:')[0].prompt), 'the refuter did not get the repro command')
    })
  })

  check('with neither key set, single-test runs fall back to the unit-test command', function () {
    var bareBoot = merge(BOOT, { commands: { unitTest: 'go test ./...', lint: 'golangci-lint run' } })
    return run(BASE_ARGS, responder([{ gate: 'green', findings: [BLOCKER], refute: true }], { boot: bareBoot })).then(function (t) {
      var v = labelled(t, 'verify:')[0]
      assert(/go test \.\/\.\.\./.test(v.prompt), 'no usable fallback reached the verifier')
      assert(!/pytest/.test(v.prompt), 'fell back to pytest for a Go repo')
    })
  })

  check('the verify-lead is given the anti-anchoring read order', function () {
    return run(BASE_ARGS, responder([{ gate: 'green', findings: [] }])).then(function (t) {
      var vl = byLabel(t, 'verify-lead#1')
      assert(/ONLY THEN read [^\n]*IMPLEMENTATION\.md/.test(vl.prompt), 'the anti-anchoring rule is missing')
    })
  })

  check('verifiers are held to the falsification gate', function () {
    return run(BASE_ARGS, responder([{ gate: 'green', findings: [] }])).then(function (t) {
      labelled(t, 'verify:').forEach(function (a) {
        assert(/severity=blocker ONLY if/.test(a.prompt), a.label + ' is not held to the falsification gate')
      })
    })
  })

  check('refuters default to refuted when uncertain', function () {
    return run(BASE_ARGS, responder([{ gate: 'green', findings: [BLOCKER], refute: true }])).then(function (t) {
      labelled(t, 'refute:').forEach(function (a) {
        assert(/Default to refuted=true when uncertain/.test(a.prompt), a.label + ' has no uncertainty default')
      })
    })
  })

  check('both sides append to HISTORY.md and LOG.md', function () {
    return run(BASE_ARGS, responder([{ gate: 'green', findings: [] }])).then(function (t) {
      var implSide = [byLabel(t, 'implement-lead#1'), byLabel(t, 'integrate#1')]
      var verifySide = [byLabel(t, 'verify-lead#1'), byLabel(t, 'verdict#1')]
      implSide.concat(verifySide).forEach(function (a) {
        assert(a, 'a lead node is missing')
        assert(/HISTORY\.md/.test(a.prompt), a.label + ' does not write HISTORY.md')
        assert(/LOG\.md/.test(a.prompt), a.label + ' does not write LOG.md')
      })
      assert(/Side=implement/.test(implSide[0].prompt), 'the implement side is not tagged in HISTORY.md')
      assert(/Side=verify/.test(verifySide[0].prompt), 'the verify side is not tagged in HISTORY.md')
      assert(/IMPLEMENTATION\.md/.test(implSide[1].prompt), 'the integrator does not write IMPLEMENTATION.md')
      assert(/VERDICT\.md/.test(verifySide[1].prompt), 'the verify-lead does not write VERDICT.md')
      assert(/PLAN\.md/.test(implSide[0].prompt), 'the implement-lead does not write PLAN.md')
    })
  })

  // --- integration and report ----------------------------------------------

  check('the integration gate runs once, only after SHIP', function () {
    return run(BASE_ARGS, responder([{ gate: 'green', findings: [] }])).then(function (t) {
      eq(labelled(t, 'integration').length, 1, 'integration spawns')
      eq(t.result.integration.green, true, 'integration result')
    })
  })

  check('a BLOCKED run skips integration but still writes the report', function () {
    return run(merge(BASE_ARGS, { maxIterations: 1 }), responder([{ gate: 'green', findings: [BLOCKER], refute: false }])).then(function (t) {
      eq(labelled(t, 'integration').length, 0, 'integration ran on a blocked run')
      var rep = byLabel(t, 'reporter')
      assert(rep, 'no report was produced for a blocked run')
      assert(!/--open/.test(rep.prompt), 'a blocked run must not auto-open the report')
      assert(/ship_state/.test(rep.prompt), 'the reporter was not told the ship state')
    })
  })

  check('a red integration gate triggers exactly one repair pass', function () {
    var first = true
    var base = responder([{ gate: 'green', findings: [] }])
    return run(BASE_ARGS, function (call) {
      if (call.label === 'integration' && first) {
        first = false
        return { green: false, selected: ['tests/integration/test_a.py'], result: 'fail', failureOutput: 'ConnectionError' }
      }
      return base(call)
    }).then(function (t) {
      eq(labelled(t, 'integration-repair').length, 1, 'repair passes')
      eq(labelled(t, 'integration-recheck').length, 1, 'rechecks')
      eq(t.result.decision, 'SHIP', 'decision after a successful repair')
    })
  })

  check('an integration failure that survives the repair ends BLOCKED', function () {
    var base = responder([{ gate: 'green', findings: [] }])
    return run(BASE_ARGS, function (call) {
      if (call.label === 'integration' || call.label === 'integration-recheck') {
        return { green: false, selected: ['tests/integration/test_a.py'], result: 'fail', failureOutput: 'ConnectionError' }
      }
      return base(call)
    }).then(function (t) {
      eq(t.result.decision, 'BLOCKED', 'decision')
    })
  })

  check('skipIntegration bypasses the integration gate', function () {
    return run(merge(BASE_ARGS, { skipIntegration: true }), responder([{ gate: 'green', findings: [] }])).then(function (t) {
      eq(labelled(t, 'integration').length, 0, 'integration spawns')
      eq(t.result.decision, 'SHIP', 'decision')
    })
  })

  // The orchestration now happens inside a background workflow, so the report is the only place
  // a human can see WHY the run went the way it did. The script is the only observer of that, so
  // its trace must reach the page unaltered.
  check('the reporter is handed the decision trace and told to copy it verbatim', function () {
    return run(BASE_ARGS, responder([
      { gate: 'red' },
      { gate: 'green', findings: [BLOCKER], refute: true },
    ])).then(function (t) {
      var rep = byLabel(t, 'reporter')
      assert(/write it to[\s\S]*graph_run\.json|graph_run\.json EXACTLY as given/.test(rep.prompt),
        'the reporter is not told to write graph_run.json verbatim')
      assert(/do not re-narrate it/.test(rep.prompt), 'the reporter is not forbidden from paraphrasing the trace')
      assert(/Do NOT re-derive the iteration log/.test(rep.prompt), 'the reporter may still invent an iteration log')
      // The trace itself must be in the prompt, not a summary of it.
      assert(/AssertionError in test_key/.test(rep.prompt), 'the gate failure is missing from the trace')
      assert(/collides on unicode keys/.test(rep.prompt), 'the candidate finding is missing from the trace')
      assert(/refutations/.test(rep.prompt), 'the refutation reasons are missing from the trace')
    })
  })

  check('the trace records the refutation vote behind every candidate', function () {
    return run(BASE_ARGS, responder([{ gate: 'green', findings: [BLOCKER, OTHER_BLOCKER], refute: true }])).then(function (t) {
      var round = t.result.rounds[0]
      eq(round.findings.length, 2, 'findings recorded')
      round.findings.forEach(function (f) {
        eq(f.votes, 2, 'votes for ' + f.symbol)
        eq(f.refutedBy, 2, 'refutedBy for ' + f.symbol)
        eq(f.survived, false, 'survived for ' + f.symbol)
        assert(f.refutations.length > 0, 'no refutation reason recorded for ' + f.symbol)
        assert(f.reproTest, 'no repro recorded for ' + f.symbol)
        assert(f.lens, 'no lens recorded for ' + f.symbol)
      })
      assert(round.checks.length > 0, 'the derived checks were not recorded')
      eq(round.gate.unitTest, 'pass', 'gate recorded')
    })
  })

  check('a gate-RED round records why verification was skipped', function () {
    return run(BASE_ARGS, responder([
      { gate: 'red' },
      { gate: 'green', findings: [] },
    ])).then(function (t) {
      var r = t.result.rounds[0]
      eq(r.outcome, 'gate RED', 'outcome')
      eq(r.gate.unitTest, 'fail', 'gate unitTest')
      assert(/AssertionError in test_key/.test(r.gate.failureOutput), 'the failure output was not kept')
      assert(/no verifier tokens are spent/.test(r.note || ''), 'the skip reason was not recorded')
      eq(r.checks, [], 'checks recorded for a round that never verified')
      assert(r.tasks.length > 0, 'the dispatched tasks were not recorded')
    })
  })

  check('the report opens only on SHIP and never creates the PR', function () {
    return run(BASE_ARGS, responder([{ gate: 'green', findings: [] }])).then(function (t) {
      var rep = byLabel(t, 'reporter')
      assert(/--open/.test(rep.prompt), 'the report is not opened on SHIP')
      assert(/Do NOT create the PR/.test(rep.prompt), 'the reporter is not forbidden from opening the PR')
      assert(t.result.nextStep.indexOf('open the PR') !== -1, 'the caller is not told the next step')
    })
  })

  // --- runtime limits -------------------------------------------------------

  check('stays under the concurrency cap and the 1000-agent cap', function () {
    var args = merge(BASE_ARGS, { maxImplementers: 12, refuters: 5 })
    return run(args, responder([{ gate: 'green', findings: [BLOCKER, OTHER_BLOCKER], refute: true }]), 10).then(function (t) {
      assert(t.peakConcurrency <= 10, 'peak concurrency was ' + t.peakConcurrency)
      assert(t.agents.length < 1000, 'agent count was ' + t.agents.length)
      eq(t.result.decision, 'SHIP', 'decision')
    })
  })

  check('a dead implement-lead falls back to the plan on round 1', function () {
    var base = responder([{ gate: 'green', findings: [] }])
    return run(BASE_ARGS, function (call) {
      if (call.label === 'implement-lead#1') return undefined
      return base(call)
    }).then(function (t) {
      eq(labelled(t, 'impl:').length, 2, 'implementers spawned from the planner fallback')
      eq(t.result.decision, 'SHIP', 'decision')
    })
  })

  check('a dead implement-lead on a repair round stops instead of replaying the plan', function () {
    var base = responder([
      { gate: 'green', findings: [BLOCKER], refute: false },
      { gate: 'green', findings: [] },
    ])
    return run(BASE_ARGS, function (call) {
      if (call.label === 'implement-lead#2') return undefined
      return base(call)
    }).then(function (t) {
      eq(t.result.decision, 'BLOCKED', 'decision')
      eq(labelled(t, 'impl:').length, 2, 'implementers spawned (round 1 only — no plan replay)')
      assert(byLabel(t, 'reporter'), 'the report must still be written')
    })
  })

  check('an agent that dies (null result) does not crash the graph', function () {
    var base = responder([{ gate: 'green', findings: [] }])
    return run(BASE_ARGS, function (call) {
      if (call.label === 'impl:t2') return undefined   // the runtime returns null for a dead agent
      return base(call)
    }).then(function (t) {
      eq(t.result.decision, 'SHIP', 'decision')
      var integ = byLabel(t, 'integrate#1')
      assert(!/null/.test(integ.prompt.split('## Implementer results')[1].split('##')[0]), 'a null result leaked into the integrator prompt')
    })
  })

  // --- run them -------------------------------------------------------------

  var chain = Promise.resolve()
  queue.forEach(function (step) { chain = chain.then(step) })
  return chain.then(function () { return results })
}
