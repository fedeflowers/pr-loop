// Stubbed dynamic-workflow runtime, so pr-graph.js can be executed and asserted on
// without spending a single token.
//
// It reproduces what Claude Code's workflow runtime does to a script:
//   1. splits `export const meta = {...}` off the front and evaluates it separately
//   2. compiles the rest as an async function whose parameters are the runtime
//      globals: agent, parallel, pipeline, phase, log, args, budget, workflow
//   3. applies the runtime's static restrictions and its concurrency / agent caps
//
// Plain ES2020, no engine APIs — runs under any JS engine (see run_graph_tests.py).

/* exported parseWorkflow staticChecks runWorkflow */

/** Split a workflow script into { metaSource, meta, body }, the way the runtime does. */
function parseWorkflow(source) {
  var marker = 'export const meta = '
  if (source.indexOf(marker) !== 0) {
    throw new Error('`export const meta = {...}` must be the FIRST statement in the script')
  }
  var open = source.indexOf('{')
  var depth = 0
  var end = -1
  var inString = null
  for (var i = open; i < source.length; i++) {
    var c = source.charAt(i)
    if (inString) {
      if (c === '\\') { i++; continue }
      if (c === inString) inString = null
      continue
    }
    if (c === '"' || c === "'" || c === '`') { inString = c; continue }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) { end = i + 1; break } }
  }
  if (end === -1) throw new Error('unterminated meta object literal')

  var metaSource = source.slice(open, end)
  var body = source.slice(end)

  // The runtime requires a PURE literal: no spreads, calls, or interpolation.
  var scrubbed = metaSource.replace(/'(?:[^'\\]|\\.)*'/g, "''").replace(/"(?:[^"\\]|\\.)*"/g, '""')
  if (/\.\.\./.test(scrubbed)) throw new Error('meta must be a pure literal (no spreads)')
  if (/`/.test(scrubbed)) throw new Error('meta must be a pure literal (no template interpolation)')
  if (/[A-Za-z_$][\w$]*\s*\(/.test(scrubbed)) throw new Error('meta must be a pure literal (no calls)')

  var meta = new Function('return (' + metaSource + ')')()
  if (!meta.name || !meta.description) throw new Error('meta requires `name` and `description`')
  return { metaSource: metaSource, meta: meta, body: body }
}

/**
 * Blank out comments and string/template contents in one pass, so the static checks
 * below see only executable code. Regex literals are not tracked — the workflow
 * script must not use them (none of the checks below would false-positive anyway).
 */
function stripNonCode(src) {
  var out = ''
  var i = 0
  while (i < src.length) {
    var c = src.charAt(i)
    var next = src.charAt(i + 1)
    if (c === '/' && next === '/') {
      while (i < src.length && src.charAt(i) !== '\n') i++
      continue
    }
    if (c === '/' && next === '*') {
      i += 2
      while (i < src.length && !(src.charAt(i) === '*' && src.charAt(i + 1) === '/')) {
        if (src.charAt(i) === '\n') out += '\n'
        i++
      }
      i += 2
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      var quote = c
      out += quote
      i++
      while (i < src.length) {
        var d = src.charAt(i)
        if (d === '\\') { i += 2; continue }
        if (d === quote) break
        if (d === '\n') out += '\n'
        i++
      }
      out += quote
      i++
      continue
    }
    out += c
    i++
  }
  return out
}

/** The static checks the real runtime applies before launching a script. */
function staticChecks(body) {
  var problems = []
  var s = stripNonCode(body)

  if (/\bDate\.now\s*\(/.test(s)) problems.push('Date.now() is unavailable in workflow scripts')
  if (/\bMath\.random\s*\(/.test(s)) problems.push('Math.random() is unavailable in workflow scripts')
  if (/\bnew\s+Date\s*\(\s*\)/.test(s)) problems.push('argless new Date() is unavailable in workflow scripts')
  if (/\bimport\s*\(/.test(s)) problems.push('import() is not available in workflow scripts')
  if (/(^|[^.\w])require\s*\(/.test(s)) problems.push('no Node.js API access in workflow scripts')
  if (/\bawait\s+using\b/.test(s)) problems.push("'await using' declarations are not supported")
  if (/\bwith\s*\(/.test(s)) problems.push("'with' statements are not supported")
  if (/^\s*(?:interface|type)\s+[A-Za-z_$][\w$]*\s*[={]/m.test(s)) problems.push('TypeScript syntax is not supported')
  if (/\)\s*:\s*(?:string|number|boolean|void|any|unknown)\b/.test(s)) problems.push('TypeScript annotations are not supported')
  return problems
}

/**
 * Execute a workflow script body against the stubbed runtime.
 *
 * opts.args            the `args` global
 * opts.respond(call)   returns what agent() resolves to; undefined means the agent died
 * opts.concurrencyCap  mirrors the runtime's min(16, cores - 2) cap (default 10)
 */
function runWorkflow(source, opts) {
  var parsed = parseWorkflow(source)
  var problems = staticChecks(parsed.body)
  if (problems.length) throw new Error('static checks failed:\n  - ' + problems.join('\n  - '))

  var trace = { meta: parsed.meta, phases: [], logs: [], agents: [], peakConcurrency: 0, result: null }
  var live = 0
  var seq = 0
  var cap = typeof opts.concurrencyCap === 'number' ? opts.concurrencyCap : 10

  function agent(prompt, o) {
    o = o || {}
    var call = { index: seq++, prompt: prompt, opts: o, label: o.label, phase: o.phase, model: o.model }
    trace.agents.push(call)
    if (trace.agents.length > 1000) throw new Error('Workflow agent() call cap reached (1000)')
    live++
    if (live > trace.peakConcurrency) trace.peakConcurrency = live
    if (live > cap) throw new Error('exceeded the concurrency cap of ' + cap)
    // One microtask turn, so genuinely-parallel calls overlap and sequential ones do not.
    return Promise.resolve().then(function () {
      return opts.respond(call)
    }).then(function (result) {
      live--
      call.result = result
      return result === undefined ? null : result
    }, function (err) {
      live--
      throw err
    })
  }

  function parallel(thunks) {
    if (!Array.isArray(thunks)) {
      return Promise.reject(new Error('parallel() expects an array of functions, not promises'))
    }
    for (var i = 0; i < thunks.length; i++) {
      if (typeof thunks[i] !== 'function') {
        return Promise.reject(new Error('parallel() expects an array of functions, not promises. Wrap each call: () => agent(...)'))
      }
    }
    if (thunks.length > 4096) return Promise.reject(new Error('parallel() accepts at most 4096 items'))
    // Never rejects: a thunk that throws resolves to null.
    return Promise.all(thunks.map(function (t) {
      return Promise.resolve().then(t).then(function (v) { return v }, function () { return null })
    }))
  }

  function pipeline(items) {
    var stages = Array.prototype.slice.call(arguments, 1)
    if (!Array.isArray(items)) return Promise.reject(new Error('pipeline() expects an array as the first argument'))
    for (var i = 0; i < stages.length; i++) {
      if (typeof stages[i] !== 'function') return Promise.reject(new Error('pipeline() stages must be functions'))
    }
    if (items.length > 4096) return Promise.reject(new Error('pipeline() accepts at most 4096 items'))
    // No barrier between stages: each item flows through every stage independently.
    return Promise.all(items.map(function (item, index) {
      var chain = Promise.resolve(item)
      stages.forEach(function (stage) {
        chain = chain.then(function (prev) { return stage(prev, item, index) })
      })
      return chain.then(function (v) { return v }, function () { return null })
    }))
  }

  var runtime = {
    agent: agent,
    parallel: parallel,
    pipeline: pipeline,
    phase: function (title) { trace.phases.push(title) },
    log: function (msg) { trace.logs.push(msg) },
    args: opts.args,
    budget: { total: null, spent: function () { return 0 }, remaining: function () { return Infinity } },
    workflow: function () { return Promise.reject(new Error('nesting is one level only')) },
  }

  var names = Object.keys(runtime)
  var values = names.map(function (k) { return runtime[k] })
  var AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  var fn = AsyncFunction.apply(null, names.concat([parsed.body]))

  return fn.apply(null, values).then(function (result) {
    trace.result = result
    return trace
  })
}
