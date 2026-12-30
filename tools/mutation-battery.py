"""Mutation battery for the per-participant configuration slice.

ADVISORY. Run by hand, never in CI, and it gates nothing: it reports which
stated guarantees are enforced by a test and which are only asserted in prose.

    python tools/mutation-battery.py            # all mutants
    python tools/mutation-battery.py M07-size-bound-in-characters   # named only

Selection is an EXACT match on the whole id, not a prefix. A name that is no
row's id, such as `M07`, stops the run before the control, with an error that
names it. Note also that the M00 control runs the union of EVERY mutant's test
files regardless of the subset chosen, and refuses to proceed unless that union
is green.

Every mutation disables ONE stated guarantee. A guarantee whose mutant SURVIVES
is a claim no test enforces, and the claim -- not the test -- is what gets
corrected. Verdicts are KILLED / SURVIVED / INVALID / HUNG, and the last two
matter as much as the first:

  * INVALID means the mutation did not change the file, usually because a
    refactor moved the code its needle pointed at. Scoring that as SURVIVED
    would invent a coverage gap; scoring it as KILLED would hide a real one.
  * HUNG means the suite did not finish. It is a distinct verdict because a
    battery whose failure mode is "produces no output" needs one.

Windows specifics, all learned the hard way and all load-bearing here:

  * `Popen` + `DEVNULL`, never `subprocess.run(timeout=..., shell=True)`. That
    call kills `cmd.exe` and leaves the `node` grandchild holding the stdout
    pipe, so the parent then blocks forever reading a pipe nobody will close --
    reporting nothing, scoring nothing, and orphaning test runners.
  * `taskkill /F /T` kills the process TREE, not just its root.
  * every verdict is flushed, so a wedged battery is distinguishable from a
    slow one.
  * the tree is restored in a `finally`, so a hang cannot stack the next mutant
    on top of the last. Check `git status` afterwards regardless.
"""
import hashlib
import io
import os
import subprocess
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TIMEOUT = 240

# (id, file, needle, replacement, [test files whose failure counts as a kill])
MUTANTS = [
    # --- participantConfiguration.ts: the add-only merge -------------------
    ('M01-merge-overwrites', 'src/participantConfiguration.ts',
     '    throw new ConfigurationCollisionError(path);\n  }\n}',
     '    target[key] = cloneJson(incoming);\n  }\n}',
     ['src/requestShape.test.ts', 'src/participantConfiguration.test.ts']),
    ('M02-merge-is-noop', 'src/participantConfiguration.ts',
     '  const merged: Record<string, unknown> = { ...body };\n  mergeInto(merged, configuration, \'\');',
     '  const merged: Record<string, unknown> = { ...body };',
     ['src/requestShape.test.ts', 'src/participantConfiguration.test.ts']),
    ('M03-merge-shallow-only', 'src/participantConfiguration.ts',
     '    if (isPlainObject(existing) && isPlainObject(incoming)) {',
     '    if (false && isPlainObject(existing) && isPlainObject(incoming)) {',
     ['src/requestShape.test.ts', 'src/participantConfiguration.test.ts']),
    ('M04-merge-shares-structure', 'src/participantConfiguration.ts',
     '      target[key] = cloneJson(incoming);\n      continue;',
     '      target[key] = incoming;\n      continue;',
     ['src/participantConfiguration.test.ts']),

    # --- the digest ---------------------------------------------------------
    ('M05-digest-not-canonical', 'src/participantConfiguration.ts',
     'return sha256Hex(canonicalize(configuration));',
     'return sha256Hex(JSON.stringify(configuration));',
     ['src/participantConfiguration.test.ts']),

    # --- structural validation ---------------------------------------------
    ('M06-size-bound-removed', 'src/participantConfiguration.ts',
     '  if (bytes > MAX_CONFIGURATION_CANONICAL_BYTES) {',
     '  if (false && bytes > MAX_CONFIGURATION_CANONICAL_BYTES) {',
     ['src/participantConfiguration.test.ts']),
    ('M07-size-bound-in-characters', 'src/participantConfiguration.ts',
     "  const bytes = Buffer.byteLength(canonicalize(value), 'utf8');",
     '  const bytes = canonicalize(value).length;',
     ['src/participantConfiguration.test.ts']),
    ('M08-identifier-bound-removed', 'src/participantConfiguration.ts',
     '  if (identifierBytes > MAX_ENTRANT_IDENTIFIER_BYTES) {',
     '  if (false && identifierBytes > MAX_ENTRANT_IDENTIFIER_BYTES) {',
     ['src/participantConfiguration.test.ts']),
    ('M09-nonfinite-accepted', 'src/participantConfiguration.ts',
     "    if (!Number.isFinite(value)) violations.push(`${where} is a non-finite number`);",
     '    if (false) violations.push(`${where}`);',
     ['src/participantConfiguration.test.ts']),
    ('M10-proto-key-accepted', 'src/participantConfiguration.ts',
     '      if (key === FORBIDDEN_KEY) {\n        violations.push(`${where} uses the reserved key "${FORBIDDEN_KEY}"`);\n        continue;\n      }',
     '      if (false) { continue; }',
     ['src/participantConfiguration.test.ts']),

    # --- declared versus sent ----------------------------------------------
    ('M11-evidence-never-fires', 'src/participantConfiguration.ts',
     '  const violations: string[] = [];\n  for (const leaf of configurationLeaves(declared)) {',
     '  const violations: string[] = [];\n  for (const leaf of [] as Array<{ path: string; value: unknown }>) {',
     ['src/participantConfiguration.test.ts', 'src/scoring.test.ts', 'src/requestShape.test.ts']),
    ('M12-evidence-presence-only', 'src/participantConfiguration.ts',
     '    if (canonicalizeUnknown(found.value) !== canonicalizeUnknown(leaf.value)) {',
     '    if (false) {',
     ['src/participantConfiguration.test.ts', 'src/scoring.test.ts', 'src/requestShape.test.ts']),
    ('M13-leaves-top-level-only', 'src/participantConfiguration.ts',
     '    if (isPlainObject(member)) {\n      collectLeaves(member, segments, leaves);\n      continue;\n    }',
     '    if (false) { continue; }',
     ['src/participantConfiguration.test.ts']),

    # --- requestPlan.ts -----------------------------------------------------
    ('M14-evidence-empty', 'src/providers/requestPlan.ts',
     '    if (!prompt.has(key)) requestParams[key] = body[key];',
     '    if (false) requestParams[key] = body[key];',
     ['src/requestShape.test.ts']),
    ('M15-prompt-recorded', 'src/providers/requestPlan.ts',
     '  const prompt = new Set(spec.promptKeys);',
     '  const prompt = new Set<string>();',
     ['src/requestShape.test.ts']),
    ('M16-configuration-not-merged', 'src/providers/requestPlan.ts',
     '  const body = applyConfiguration(spec.body, spec.configuration);',
     '  const body = { ...spec.body };',
     ['src/requestShape.test.ts', 'src/records.test.ts']),

    # --- family.ts: the entrant collision -----------------------------------
    ('M17-collision-ignores-configuration', 'src/providers/family.ts',
     'JSON.stringify([id.trim().toLowerCase(), arm.configurationSha256])',
     'JSON.stringify([id.trim().toLowerCase()])',
     ['src/family.test.ts']),
    ('M18-collision-removed', 'src/providers/family.ts',
     '      if (prior && prior.participantId !== arm.participantId) {',
     '      if (false) {',
     ['src/family.test.ts', 'src/lineOpenSpine.test.ts']),

    # --- scoring.ts: the roster stamp is VERIFIED, not read ------------------
    ('M19-stamp-never-read', 'src/scoring.ts',
     '  if (run.armRoster !== null) {',
     '  if (false && run.armRoster !== null) {',
     ['src/scoring.test.ts']),
    ('M20-stamp-digest-not-recomputed', 'src/scoring.ts',
     '      if (recomputed !== entry.configurationSha256) {',
     '      if (false) {',
     ['src/scoring.test.ts']),
    ('M21-stamp-not-compared-to-precommitment', 'src/scoring.ts',
     '      if (entry.configurationSha256 !== expectedDigest) {',
     '      if (false) {',
     ['src/scoring.test.ts']),
    ('M22-response-digest-unchecked', 'src/scoring.ts',
     '      if (response.configurationSha256 !== entry.configurationSha256) {',
     '      if (false) {',
     ['src/scoring.test.ts']),
    ('M23-evidence-gate-skipped', 'src/scoring.ts',
     '      for (const violation of configurationEvidenceViolations(declared, attempt.requestParams)) {',
     '      for (const violation of [] as string[]) {',
     ['src/scoring.test.ts']),
    ('M24-stamp-parsed-as-absent', 'src/scoring.ts',
     '    armRoster: meta.armRoster ?? null,',
     '    armRoster: null,',
     ['src/scoring.test.ts']),
    ('M25-collision-input-drops-digest', 'src/scoring.ts',
     '      configurationSha256: configurationSha256(arm.configuration),\n      reportedModelIds:',
     "      configurationSha256: '',\n      reportedModelIds:",
     ['src/scoring.test.ts']),

    # --- records.ts: what gets stamped --------------------------------------
    ('M26-stamp-constant-configuration', 'src/records.ts',
     '        configuration: arm.configuration,\n        configurationSha256: configurationSha256(arm.configuration),',
     '        configuration: {},\n        configurationSha256: configurationSha256({}),',
     ['src/records.test.ts']),
    ('M27-arm-row-digest-dropped', 'src/records.ts',
     '      configurationSha256: configurationSha256(result.arm.configuration),\n      reportedModelId: reportedModelId(result),',
     '      reportedModelId: reportedModelId(result),',
     ['src/records.test.ts']),
    ('M28-roster-stamp-dropped', 'src/records.ts',
     '    armRoster: env.expectedArms.map((participantId) => {',
     '    armRosterDisabled: env.expectedArms.map((participantId) => {',
     ['src/records.test.ts']),

    # --- runner.ts: the configuration reaches the provider -------------------
    ('M29-runner-drops-configuration', 'src/runner.ts',
     '      configuration: adapter.arm.configuration,',
     '      configuration: {},',
     ['src/records.test.ts']),

    # --- manifestValidate.ts -------------------------------------------------
    ('M30-manifest-digest-unchecked', 'src/manifestValidate.ts',
     '    if (declared !== inCode) {',
     '    if (false) {',
     ['src/manifestValidate.test.ts']),
    ('M31-credential-check-removed', 'src/manifestValidate.ts',
     '  if (redactSecrets(canonicalText) !== canonicalText) {',
     '  if (false) {',
     ['src/manifestValidate.test.ts']),
    ('M32-mergeability-not-checked', 'src/manifestValidate.ts',
     '  violations.push(...mergeabilityViolations(arm.participantId, arm.configuration));',
     '  violations.push();',
     ['src/manifestValidate.test.ts']),
    ('M33-mergeability-samples-one-leg', 'src/manifestValidate.ts',
     "    { label: 'the initial leg', options: { tools: 'declared', maxOutputTokens: 16_000 } },",
     "    { label: 'the repair leg only', options: { tools: 'none', maxOutputTokens: 16_000 } },",
     ['src/manifestValidate.test.ts']),

    # --- fireArtifact.ts: the v1 identity refuses rather than drops -----------
    ('M34-identity-drops-configuration', 'src/fireArtifact.ts',
     '  if (Object.keys(entry.configuration).length > 0) {',
     '  if (false) {',
     ['src/fireArtifact.test.ts']),

    # --- manifest.ts: the schema gate ----------------------------------------
    ('M35-manifest-configuration-optional', 'src/manifest.ts',
     '    configuration: participantConfigurationSchema,',
     '    configuration: participantConfigurationSchema.optional().default({}),',
     ['src/manifest.test.ts', 'src/manifestValidate.test.ts']),
    ('M36-manifest-skips-configuration-validation', 'src/manifest.ts',
     '    for (const violation of configurationViolations(arm.configuration, {',
     '    for (const violation of [] as string[]) { void configurationViolations; }\n    for (const violation of [] as string[]) { void ({',
     ['src/manifest.test.ts']),
# --- fixes from the adversarial pass -------------------------------------
    ('M37-record-only-names-unprotected', 'src/providers/requestPlan.ts',
     '    if (recordOnly.has(key)) throw new ConfigurationRecordCollisionError(key);',
     '    if (false) throw new ConfigurationRecordCollisionError(key);',
     ['src/requestShape.test.ts']),
    ('M38-dotted-key-accepted', 'src/participantConfiguration.ts',
     "      if (key.includes('.')) {",
     "      if (false) {",
     ['src/participantConfiguration.test.ts']),
    ('M39-collision-digest-unvalidated', 'src/providers/family.ts',
     '    if (!/^[0-9a-f]{64}$/.test(arm.configurationSha256)) {',
     '    if (false) {',
     ['src/family.test.ts']),
    ('M40-no-boot-entrant-check', 'src/manifestValidate.ts',
     '    if (prior !== undefined && prior !== arm.participantId) {',
     '    if (false) {',
     ['src/manifestValidate.test.ts']),
    ('M41-configuration-checks-after-the-guards', 'src/manifestValidate.ts',
     '    for (const violation of configurationViolationsFor(arm)) {\n      violations.push(`roster arm "${arm.participantId}" ${violation}`);\n    }\n    if (seen.has(arm.participantId)) {',
     '    if (seen.has(arm.participantId)) {',
     ['src/manifestValidate.test.ts']),
    ('M42-stamped-provider-unchecked', 'src/scoring.ts',
     '      if (entry.provider !== arm.provider) {',
     '      if (false) {',
     ['src/scoring.test.ts']),
    ('M43-stamped-model-unchecked', 'src/scoring.ts',
     '      if (entry.requestedModelId !== arm.requestedModelId) {',
     '      if (false) {',
     ['src/scoring.test.ts']),
    ('M44-decision-digest-unchecked', 'src/scoring.ts',
     '      if (pick.configurationSha256 !== entry.configurationSha256) {',
     '      if (false) {',
     ['src/scoring.test.ts']),
    ('M45-decision-missing-digest-allowed', 'src/scoring.ts',
     '      if (pick.configurationSha256 === null) {',
     '      if (false) {',
     ['src/scoring.test.ts']),
    # Two `['repair', response.repair],` lines exist; anchor on the one paired
    # with the attempt leg inside the evidence loop.
    ('M46-repair-leg-not-evidenced', 'src/scoring.ts',
     "      ['attempt', response.attempt],\n      ['repair', response.repair],",
     "      ['attempt', response.attempt],",
     ['src/scoring.test.ts']),
    ('M47-mock-drops-configuration', 'src/mock.ts',
     '        requestParams: applyConfiguration(response.requestParams, configuration),',
     '        requestParams: response.requestParams,',
     ['src/requestShape.test.ts']),
    ('M48-fake-drops-configuration', 'src/realShapedFake.ts',
     '        requestParams: applyConfiguration(response.requestParams, configuration),',
     '        requestParams: response.requestParams,',
     ['src/requestShape.test.ts']),
# --- fixes from the PR #101 review ---------------------------------------
    ('M49-empty-nested-object-accepted', 'src/participantConfiguration.ts',
     "    if (!insideArray && segments.length > 0 && Object.keys(value).length === 0) {",
     '    if (false) {',
     ['src/participantConfiguration.test.ts', 'src/requestShape.test.ts']),
    ('M50-nul-accepted', 'src/participantConfiguration.ts',
     "return 'contains a NUL, which jsonb cannot store';",
     'return null;',
     ['src/participantConfiguration.test.ts']),
    ('M51-lone-surrogate-accepted', 'src/participantConfiguration.ts',
     "  if (LONE_SURROGATE.test(text)) return 'contains a lone surrogate, which is not valid JSON';",
     '  if (false) return null;',
     ['src/participantConfiguration.test.ts']),
    ('M52-raw-proto-not-prescanned', 'src/manifest.ts',
     '  if (protoAt !== null) {',
     '  if (false) {',
     ['src/manifest.test.ts']),
    ('M53-erased-request-evidence-allowed', 'src/scoring.ts',
     '        if (run.armRoster !== null && reachedProvider(attempt)) {',
     '        if (false) {',
     ['src/scoring.test.ts']),
    ('M54-reached-provider-always-false', 'src/scoring.ts',
     '    attempt.answerText !== null ||',
     '    false ||',
     ['src/scoring.test.ts']),
# --- the empty-key / path-encoding correction -----------------------------
    ('M55-empty-key-accepted', 'src/participantConfiguration.ts',
     "      if (key === '') {",
     '      if (false) {',
     ['src/participantConfiguration.test.ts']),
    # COMPOUND, and it has to be. Mutating the root sentinel alone is an
    # EQUIVALENT mutant: with the empty-key rule in force no path segment can
    # ever be the empty string, so `segments.length > 0` and
    # `segments.join('.') !== ''` cannot disagree, and it would report SURVIVED
    # forever. Disabling BOTH is what scores the second line of defence --
    # measured: with only the key rule gone, the sentinel fix still refuses
    # `{"":{}}` as an empty object.
    ('M56-both-empty-key-defences-removed', 'src/participantConfiguration.ts',
     ("      if (key === '') {",
      "    if (!insideArray && segments.length > 0 && Object.keys(value).length === 0) {"),
     ('      if (false) {',
      "    if (!insideArray && segments.join('.') !== '' && Object.keys(value).length === 0) {"),
     ['src/participantConfiguration.test.ts']),
    ('M57-resolution-splits-a-joined-path', 'src/participantConfiguration.ts',
     '    const found = resolvePath(requestParams, leaf.segments);',
     "    const found = resolvePath(requestParams, leaf.path.split('.'));",
     ['src/participantConfiguration.test.ts']),
# --- publication mechanics: the process bound, the entrant, the gate --------
# Everything below pins a guarantee this PR states in prose. A guarantee with
# no mutant behind it is a sentence, not a property.
    ('M58-close-never-destroys-handles', 'src/benchmarkServingClient.ts',
     '  if (drained) return;',
     '  return;',
     ['src/benchmarkServingClient.test.ts']),
    ('M59-release-without-the-error', 'src/store/campaignTickJournal.ts',
     '        client.release(failure);',
     '        client.release();',
     ['src/store/campaignTickJournal.test.ts']),
    # Removes the bound rather than lengthening it. A mutant that sets the
    # deadline to an hour is UNSCOREABLE: the timer is ref'd (deliberately, so a
    # short one cannot let Node exit mid-await), so an hour-long one holds the
    # process and the battery reports HUNG instead of a verdict. Deleting the
    # race leaves nothing ref'd, so the suite fails on its own timeout and the
    # process still drains.
    ('M60-rollback-unbounded', 'src/store/campaignTickJournal.ts',
     "          await Promise.race([\n"
     "            client.query('rollback', []),\n"
     "            new Promise((_, reject) => {\n"
     "              timer = setTimeout(() => reject(new Error('rollback did not answer')), rollbackTimeoutMs);\n"
     "            }),\n"
     "          ]).finally(() => { if (timer !== undefined) clearTimeout(timer); });",
     "          await client.query('rollback', []);",
     ['src/store/campaignTickJournal.test.ts']),
    ('M61-no-driver-read-timeout', 'src/benchmarkServingClient.ts',
     '    query_timeout: QUERY_TIMEOUT_MS,',
     '    query_timeout: 0,',
     ['src/benchmarkServingClient.test.ts']),
    ('M62-server-gives-up-after-the-driver', 'src/benchmarkServingClient.ts',
     'export const STATEMENT_TIMEOUT_MS = 8_000;',
     'export const STATEMENT_TIMEOUT_MS = 12_000;',
     ['src/benchmarkServingClient.test.ts']),
    ('M63-drift-count-ignored', 'src/servingStore.ts',
     '  if (driftRows > 0) {',
     '  if (false) {',
     ['src/servingStore.test.ts']),
    ('M64-a-drift-source-loses-its-label', 'src/servingStore.ts',
     "  select coalesce(t.f, 'drift.unlabelled') as f\n    from public.benchmark_participants p, input,",
     "  select t.f\n    from public.benchmark_participants p, input,",
     ['src/servingStore.test.ts']),
    ('M65-parent-found-back-to-a-literal', 'src/servingStore.ts',
     '       (select gate.ok::int from gate)        as parent_found,',
     '       1                                      as parent_found,',
     ['src/servingStore.test.ts']),
    ('M66-a-control-may-declare-a-model', 'src/servingStore.ts',
     "    if (declared) refuse('configuration_on_non_model', 'participant.modelId');",
     "    if (false) refuse('configuration_on_non_model', 'participant.modelId');",
     ['src/servingStore.test.ts']),
    ('M67-a-model-may-declare-half-an-identity', 'src/servingStore.ts',
     '  if (participant.modelId === null || participant.configuration === null) {',
     '  if (false) {',
     ['src/servingStore.test.ts']),
    ('M68-configuration-sent-uncanonicalised', 'src/servingStore.ts',
     '    configuration_canonical: canonicalConfigurationText(configuration),',
     '    configuration_canonical: JSON.stringify(configuration),',
     ['src/servingStore.test.ts']),
    ('M69-entrant-identity-not-drift-checked', 'src/servingStore.ts',
     '                 p.model_id     is distinct from input.model_id,',
     '                 false,',
     ['src/servingStore.test.ts']),
    ('M70-unconfigured-reads-as-success', 'src/projectRunMain.ts',
     '      ? PROJECT_EXIT.unconfigured',
     '      ? PROJECT_EXIT.ok',
     ['src/projectRunMain.test.ts']),
    ('M71-a-refused-publisher-reads-as-success', 'src/projectRunMain.ts',
     '      : PROJECT_EXIT.refused;',
     '      : PROJECT_EXIT.ok;',
     ['src/projectRunMain.test.ts']),
# --- the seal's immutable facts, the rationale binding, the capability gate ---
    ('M72-only-the-forecast-digest-is-drift-checked', 'src/servingStore.ts',
     "                 d.rationale_digest is distinct from input.rationale_digest,",
     '                 false,',
     ['src/servingStore.test.ts']),
    ('M73-rationale-not-bound-to-its-seal', 'src/servingStore.ts',
     '   where parent.rationale_digest is distinct from input.rationale_digest',
     '   where false',
     ['src/servingStore.test.ts']),
    ('M74-rationale-digest-taken-before-redaction', 'src/servingStore.ts',
     '    rationale_digest: sha256Hex(prose),',
     '    rationale_digest: sha256Hex(rationale.rationale),',
     ['src/servingStore.test.ts']),
    ('M75-any-capability-will-do', 'src/benchmarkServingClient.ts',
     '  if (capability < requiredCapability) {',
     '  if (false) {',
     ['src/benchmarkServingClient.test.ts']),
    # The caller's requirement, not the run paths' constant, is what decides:
    # a build that quietly compares against REQUIRED_SERVING_CAPABILITY opens
    # the scores publisher against a schema that cannot hold a label. Killed by
    # the scores-held probe mode, whose answer satisfies the constant and falls
    # short of the requirement.
    ('M75b-requirement-collapses-to-the-constant', 'src/benchmarkServingClient.ts',
     '  const requiredCapability = options.requiredCapability ?? REQUIRED_SERVING_CAPABILITY;',
     '  const requiredCapability = REQUIRED_SERVING_CAPABILITY;',
     ['src/benchmarkServingClient.test.ts']),
    ('M76-unreadable-capability-reads-as-current', 'src/benchmarkServingClient.ts',
     '    capability = 0;',
     '    capability = REQUIRED_SERVING_CAPABILITY;',
     ['src/benchmarkServingClient.test.ts']),
    ('M77-a-text-version-satisfies-the-gate', 'src/benchmarkServingClient.ts',
     "  return typeof version === 'number' && Number.isInteger(version) ? version : 0;",
     '  return Number(version);',
     ['src/benchmarkServingClient.test.ts']),

    # --- PR4: the run paths publish, and cannot be failed by publishing ----
    ('M78-mirror-rethrows', 'src/servingPublisher.ts',
     '    return null;\n  }\n}',
     '    throw error;\n  }\n}',
     ['src/servingPublisher.test.ts', 'src/watch.test.ts']),
    ('M79-integrity-unguarded', 'src/servingPublisher.ts',
     '  let broken: string | null;\n  try {\n    broken = verifyArtifactIntegrity(text);\n'
     '  } catch (error) {\n    broken = `the artifact could not be verified (${describeError(error)})`;\n  }',
     '  const broken = verifyArtifactIntegrity(text);',
     ['src/servingPublisher.test.ts']),
    ('M80-deadline-on-wall-clock', 'src/servingPublisher.ts',
     'export const publicationNowMs = (): number => performance.now();',
     'export const publicationNowMs = (): number => Date.now();',
     ['src/servingPublisher.test.ts']),
    ('M81-fire-does-not-publish', 'src/watch.ts',
     '  await mirrorRunArtifact(cfg.serving, runFile, { line: cfg.log, error: cfg.logError });',
     '  if (runFile === \'\') await mirrorRunArtifact(cfg.serving, runFile, { line: cfg.log, error: cfg.logError });',
     ['src/watch.test.ts']),
    ('M82-watch-dry-run-dials', 'src/watchMain.ts',
     '  const serving = options.dryRun\n    ? dryRunServing()\n    : await openBenchmarkServing({ onError: printError });',
     '  const serving = await openBenchmarkServing({ onError: printError });',
     ['src/servingActivation.test.ts']),
    ('M83-smoke-dry-run-dials', 'src/shadowSmoke.ts',
     '  const serving = options.dryRun\n    ? dryRunServing()\n    : await openBenchmarkServing({ onError: printError });',
     '  const serving = await openBenchmarkServing({ onError: printError });',
     ['src/servingActivation.test.ts']),

    # --- PR4: the schema gate's own safety properties ----------------------
    ('M84-writable-reads-as-readonly', 'src/servingSchemaGate.ts',
     "  return {\n    ok: false,\n    detail:\n      'this connection ACCEPTED a write.",
     "  return {\n    ok: true,\n    detail:\n      'this connection ACCEPTED a write.",
     ['src/servingSchemaGate.test.ts']),
    ('M85-local-by-string-prefix', 'src/servingSchemaGate.ts',
     "  if (connection.kind === 'derived') return isLocalHost(connection.host);",
     "  if (connection.kind === 'derived') return connection.host.startsWith('127.')"
     " || connection.host === 'localhost';",
     ['src/servingSchemaGate.test.ts']),
    ('M86-informational-becomes-decisive', 'src/servingSchemaGate.ts',
     '      findings.filter((finding) => !finding.informational && !finding.ok).length +',
     '      findings.filter((finding) => !finding.ok).length +',
     ['src/servingSchemaGate.test.ts']),
    ('M87-no-row-count-bookend', 'src/servingSchemaGate.ts',
     '      (unmoved ? 0 : 1);',
     '      0;',
     ['src/servingSchemaGate.test.ts']),
    ('M88-runs-checks-on-a-writable-connection', 'src/servingSchemaGate.ts',
     '    if (!readOnly.ok) return GATE_EXIT.refused;',
     '',
     ['src/servingSchemaGate.test.ts']),

    # --- PR4 round 2: a dropped connection must not kill the process --------
    ('M89-pool-has-no-error-listener', 'src/benchmarkServingClient.ts',
     "  pool.on('error', (error: unknown) => {",
     "  pool.on('__no_listener_for_error', (error: unknown) => {",
     ['src/benchmarkServingClient.test.ts']),
    ('M90-pinned-client-has-no-error-listener', 'src/store/campaignTickJournal.ts',
     "      client.on?.('error', absorb);",
     '      void absorb;',
     ['src/store/campaignTickJournal.test.ts', 'src/benchmarkServingClient.test.ts']),

    # --- PR4 round 2: the gate's widened questions --------------------------
    ('M91-reach-check-ignores-column-grants', 'src/servingSchemaGate.ts',
     "                      has_any_column_privilege(c.oid, 'SELECT')",
     "                      has_table_privilege(c.oid, 'SELECT')",
     ['src/servingSchemaGate.test.ts']),
    ('M92-bookend-treats-unreadable-as-unchanged', 'src/servingSchemaGate.ts',
     '    const unmoved = before !== null && after !== null && before === after;',
     '    const unmoved = before === after;',
     ['src/servingSchemaGate.test.ts']),
    # The publishScores sibling carries the identical three-line default block,
    # so both M93 needles anchor on the line that FOLLOWS the defaults — the
    # only line the two functions do not share.
    ('M93-deadline-default-not-wired', 'src/servingPublisher.ts',
     '  const nowMs = timing.nowMs ?? publicationNowMs;\n'
     '  const deadlineMs = timing.deadlineMs ?? PUBLICATION_DEADLINE_MS;\n'
     '  const perWriteTimeoutMs = timing.perWriteTimeoutMs ?? PER_WRITE_TIMEOUT_MS;\n'
     '  const tally = new Tally();\n'
     '  tally.skipped.push(...plan.skipped);',
     '  const nowMs = timing.nowMs ?? Date.now;\n'
     '  const deadlineMs = timing.deadlineMs ?? PUBLICATION_DEADLINE_MS;\n'
     '  const perWriteTimeoutMs = timing.perWriteTimeoutMs ?? PER_WRITE_TIMEOUT_MS;\n'
     '  const tally = new Tally();\n'
     '  tally.skipped.push(...plan.skipped);',
     ['src/servingPublisher.test.ts']),
    ('M93b-scores-deadline-default-not-wired', 'src/servingPublisher.ts',
     '  const nowMs = timing.nowMs ?? publicationNowMs;\n'
     '  const deadlineMs = timing.deadlineMs ?? PUBLICATION_DEADLINE_MS;\n'
     '  const perWriteTimeoutMs = timing.perWriteTimeoutMs ?? PER_WRITE_TIMEOUT_MS;\n'
     '  const tally = new Tally();\n'
     '  const budget = new Budget(nowMs, nowMs() + deadlineMs, perWriteTimeoutMs);',
     '  const nowMs = timing.nowMs ?? Date.now;\n'
     '  const deadlineMs = timing.deadlineMs ?? PUBLICATION_DEADLINE_MS;\n'
     '  const perWriteTimeoutMs = timing.perWriteTimeoutMs ?? PER_WRITE_TIMEOUT_MS;\n'
     '  const tally = new Tally();\n'
     '  const budget = new Budget(nowMs, nowMs() + deadlineMs, perWriteTimeoutMs);',
     ['src/servingPublisher.test.ts']),

    # --- PR4 round 3: the four blockers a second review found ---------------
    # B2: the listener that stops one uncaught crash must not become another.
    # The mutation keeps the block structure valid on purpose — replacing `try`
    # alone leaves a dangling `catch`, which is a syntax error, and a mutant that
    # cannot parse fails every mode for a reason unrelated to the guarantee.
    ('M94-error-sink-can-kill-the-process', 'src/benchmarkServingClient.ts',
     '    try {\n      onError(',
     '    if (true) {\n      onError(',
     ['src/benchmarkServingClient.test.ts']),
    ('M94b-error-sink-catch-removed', 'src/benchmarkServingClient.ts',
     '    } catch {\n      // ⚠ THE REPORTING PATH IS ITSELF A CRASH PATH.',
     '    } else if (false) {\n      // ⚠ THE REPORTING PATH IS ITSELF A CRASH PATH.',
     ['src/benchmarkServingClient.test.ts']),

    # B1.1: the forbidden readers, every verb rather than the two reads.
    ('M95-forbidden-readers-reads-only', 'src/servingSchemaGate.ts',
     "            where case when v in ('DELETE', 'TRUNCATE', 'TRIGGER')\n"
     "                       then has_table_privilege(r, 'public.' || t, v)\n"
     "                       else has_any_column_privilege(r, 'public.' || t, v) end`,",
     "            where v = 'SELECT' and has_any_column_privilege(r, 'public.' || t, v)`,",
     ['src/servingSchemaGate.test.ts']),

    # B1.2: RLS enabled is not the same as this role being able to write.
    ('M96-rls-policy-shape-unchecked', 'src/servingSchemaGate.ts',
     "        if (needsWrite && Number(row['writable']) === 0) {",
     "        if (false && needsWrite && Number(row['writable']) === 0) {",
     ['src/servingSchemaGate.test.ts']),
    ('M96b-restrictive-policy-ignored', 'src/servingSchemaGate.ts',
     "        if (Number(row['restrictive']) > 0) {",
     "        if (false && Number(row['restrictive']) > 0) {",
     ['src/servingSchemaGate.test.ts']),

    # B1.3: a SECURITY DEFINER function runs as its owner.
    ('M97-security-definer-ignored', 'src/servingSchemaGate.ts',
     '      if (rows.length === 0) {',
     '      if (true) {',
     ['src/servingSchemaGate.test.ts']),

    # A definer function is a way OUT for the writer and a way IN for a
    # browser-facing key. Asking only about the connected role closes one half.
    ('M98-security-definer-connected-role-only', 'src/servingSchemaGate.ts',
     "           cross join (select rolname::text as role from pg_roles\n"
     "                        where rolname = any($1::text[]) or rolname = current_user) as named",
     "           cross join (select current_user::text as role) as named",
     ['src/servingSchemaGate.test.ts']),

    # The async half of the reporting hazard: EPIPE is delivered as a stream
    # 'error' event AFTER the write returns, so the call-site try/catch (M94)
    # cannot see it. Distinct layers, distinct mutants.
    ('M99-no-stdio-error-guard', 'src/console.ts',
     "  stream.on('error', (error: unknown) => {",
     "  stream.on('__no_listener_for_error', (error: unknown) => {",
     ['src/benchmarkServingClient.test.ts']),

    # The guard must DISCRIMINATE, not blanket-absorb. An empty listener reads as
    # "tolerate a closed pipe" and behaves as "ignore every output fault".
    ('M100-guard-absorbs-everything', 'src/console.ts',
     '    if (isConsumerGone(error)) return;',
     '    return;',
     ['src/console.test.ts']),
    ('M100b-guard-reports-every-time', 'src/console.ts',
     '    if (reported) return;',
     '    if (false) return;',
     ['src/console.test.ts']),

    # The two installs are separate lines, and a case that emits on only one
    # stream leaves the other pinned by nothing. Measured: with the stderr emit
    # alone, deleting the stdout install left the suite green while a run piped
    # into `head` still died.
    ('M101-stdout-guard-not-installed', 'src/console.ts',
     "guardStream('stdout', process.stdout, (line) => process.stderr.write(",
     "void ('stdout', process.stdout, (line) => process.stderr.write(",
     ['src/benchmarkServingClient.test.ts']),
    ('M101b-stderr-guard-not-installed', 'src/console.ts',
     "guardStream('stderr', process.stderr, (line) => process.stdout.write(",
     "void ('stderr', process.stderr, (line) => process.stdout.write(",
     ['src/benchmarkServingClient.test.ts']),

    # Which stream the diagnostic lands on. Reporting a stdout fault onto stdout
    # writes to the stream that just failed, and the once-per-stream latch then
    # discards the resulting second error — total silence, suite green.
    ('M102-report-onto-the-broken-stream', 'src/console.ts',
     "guardStream('stdout', process.stdout, (line) => process.stderr.write(",
     "guardStream('stdout', process.stdout, (line) => process.stdout.write(",
     ['src/benchmarkServingClient.test.ts']),

    # --- The scores publisher: gate, mapping, statement, CLIs ----------------
    # SQL BEHAVIOR (a wrong-run score and a same-version different-value score
    # both landing as `contradiction`, a fresh-provenance replay landing as
    # `duplicate`) is pinned by `yarn store:serving` against real PostgreSQL;
    # the unit tier pins the statement's STRUCTURE and everything client-side.
    ('M103-dry-run-scores-publish', 'src/scoredProjection.ts',
     "  if (meta.sourceMode !== 'live') return no('the scored run was not a live run');",
     "  if (false) return no('the scored run was not a live run');",
     ['src/scoredProjection.test.ts', 'src/servingPublisher.test.ts']),
    ('M104-unverified-artifact-publishes', 'src/scoredProjection.ts',
     '  if (meta.integrityVerified !== true) {',
     '  if (false) {',
     ['src/scoredProjection.test.ts']),
    ('M105-second-meta-shadowed', 'src/scoredProjection.ts',
     '  if (metas.length > 1) {',
     '  if (false) {',
     ['src/scoredProjection.test.ts']),
    ('M106-cohort-namespace-open', 'src/scoredProjection.ts',
     "  if (!publishableCohortId(meta.cohortId)) return no('cohortId is outside the published namespace');",
     "  if (false) return no('cohortId is outside the published namespace');",
     ['src/scoredProjection.test.ts', 'src/scoring.test.ts']),
    ('M107-identity-coherence-unchecked', 'src/scoredProjection.ts',
     '      if (decision[field] !== expected) {',
     '      if (false) {',
     ['src/scoredProjection.test.ts']),
    ('M108-duplicate-pick-kept', 'src/scoredProjection.ts',
     '    if (seen.has(key)) {',
     '    if (false) {',
     ['src/scoredProjection.test.ts']),
    ('M109-refusal-equivalence-broken', 'src/scoredProjection.ts',
     '    refused: record.unscoredReason !== null,',
     '    refused: false,',
     ['src/scoredProjection.test.ts', 'src/scoring.test.ts']),
    ('M110-held-out-inverted', 'src/scoredProjection.ts',
     '    heldOutOfPrimary: !record.inPrimaryStratum,',
     '    heldOutOfPrimary: record.inPrimaryStratum,',
     ['src/scoredProjection.test.ts']),
    # The close columns swapped is the classic positional pair no round-trip of
    # symmetric fixtures can see; the killing fixture's decimals differ.
    ('M111-close-side-swapped', 'src/scoredProjection.ts',
     "        : record.side === 'away'\n          ? record.closing.awayDecimal\n          : record.closing.homeDecimal,",
     "        : record.side === 'away'\n          ? record.closing.homeDecimal\n          : record.closing.awayDecimal,",
     ['src/scoredProjection.test.ts', 'src/servingPublisher.test.ts']),
    # A hardcoded label or run id emits exactly what every default-valued
    # fixture carries; the killing test sits where fixture and hardcode differ.
    ('M112-label-minted-not-carried', 'src/scoredProjection.ts',
     '    label: record.label,',
     "    label: 'SMOKE_V0_NOT_A_COHORT',",
     ['src/scoredProjection.test.ts']),
    ('M112b-run-id-minted-not-carried', 'src/scoredProjection.ts',
     '    runId: record.runId,',
     "    runId: 'run-1',",
     ['src/scoredProjection.test.ts', 'src/servingPublisher.test.ts']),
    ('M113-score-statement-forgets-the-run', 'src/servingStore.ts',
     "  select 'score.runId' as f\n    from parent, input\n   where parent.run_id is distinct from input.run_id",
     "  select 'score.runId' as f\n    from parent, input\n   where false",
     ['src/servingStore.test.ts']),
    ('M113b-score-insert-ignores-drift', 'src/servingStore.ts',
     '    from parent, input\n   where not exists (select 1 from drift)\n  on conflict on constraint uq_benchmark_score_per_policy do nothing',
     '    from parent, input\n  on conflict on constraint uq_benchmark_score_per_policy do nothing',
     ['src/servingStore.test.ts']),
    # A name+flag PAIR deleted together keeps the unnest arrays parallel, so
    # only the insert-list-vs-drift-names set test can catch it.
    ('M113c-label-leaves-the-drift-comparison', 'src/servingStore.ts',
     ("'score.label','score.economicClvPct'",
      's.label                   is distinct from input.label,\n                 '),
     ("'score.economicClvPct'",
      ''),
     ['src/servingStore.test.ts']),
    ('M114-score-write-unserialized', 'src/servingStore.ts',
     '    return this.publish(SCORE_SQL, () => scorePayload(score), true);',
     '    return this.publish(SCORE_SQL, () => scorePayload(score));',
     ['src/servingStore.test.ts']),
    # The two entry wirings that decide which capability the scores paths ask
    # for. The probe's scores-held mode pins the OPTION working; these pin the
    # callers PASSING it.
    ('M115-project-scores-opens-at-run-capability', 'src/projectScoresMain.ts',
     '        requiredCapability: SCORES_SERVING_CAPABILITY,\n',
     '',
     ['src/scoredProjection.test.ts']),
    ('M115b-score-publish-opens-at-run-capability', 'src/scoreRun.ts',
     '      requiredCapability: SCORES_SERVING_CAPABILITY,\n',
     '',
     ['src/scoredProjection.test.ts']),
    # --publish is an explicit ask: a held publisher and a partial publication
    # must both reach the exit code.
    ('M116-publish-held-reads-as-success', 'src/scoreRun.ts',
     "      printError(`--publish was asked for, but nothing could be attempted`);\n      return 1;",
     "      printError(`--publish was asked for, but nothing could be attempted`);\n      return 0;",
     ['src/scoring.test.ts']),
    ('M116b-publish-partial-reads-as-success', 'src/scoreRun.ts',
     "    return unpublishedCount(summary, ndjsonPath, { line: printLine, error: printError }) > 0 ? 1 : 0;",
     "    return unpublishedCount(summary, ndjsonPath, { line: printLine, error: printError }) > 0 ? 0 : 0;",
     ['src/scoring.test.ts']),
    # The shared CLI core must ACCUMULATE failures, and a gate refusal must
    # surface its reason rather than fall through to the wrong branch.
    ('M117-cli-failures-not-accumulated', 'src/projectRunMain.ts',
     '      failed += unpublishedCount(summary, file, deps.log);',
     '      unpublishedCount(summary, file, deps.log);',
     ['src/projectRunMain.test.ts', 'src/projectScoresMain.test.ts']),
    ('M117b-gate-refusal-loses-its-reason', 'src/servingPublisher.ts',
     '  if (summary.gateRefusal !== null) {',
     '  if (false) {',
     ['src/projectRunMain.test.ts']),
    # --- Adversarial-review hardening: the three gate guards it demanded -----
    ('M118-refused-with-a-value-publishes', 'src/scoredProjection.ts',
     '    if (\n'
     '      decision.unscoredReason !== null &&\n'
     '      (decision.primaryClvPct !== null || decision.marginAdjustedClvPct !== null)\n'
     '    ) {',
     '    if (false) {',
     ['src/scoredProjection.test.ts']),
    ('M119-spliced-scorecard-tolerated', 'src/scoredProjection.ts',
     "    if (record['recordType'] !== 'participant_scorecard') continue;",
     '    if (true) continue;',
     ['src/scoredProjection.test.ts']),
    # A drift NAME labeling the comparison of a DIFFERENT column keeps the
    # arrays parallel and the name set right; only the positional pairing test
    # (and the per-arm conformance loop, on a database) can tell.
    ('M120-drift-arm-mislabeled', 'src/servingStore.ts',
     '                 s.devig_method            is distinct from input.devig_method,',
     '                 s.devig_method            is distinct from input.ladder_version,',
     ['src/servingStore.test.ts']),
    # --- The second review hold: truncation, and the label binding -----------
    # A truncated artifact must be caught by the file disagreeing with its own
    # declared counts; disabling the comparison republishes the review's
    # reproduction (meta declares 2 picks, file carries 1) as a clean pass.
    ('M121-truncated-artifact-publishes', 'src/scoredProjection.ts',
     '    if (carried !== declared) {',
     '    if (false) {',
     ['src/scoredProjection.test.ts', 'src/servingPublisher.test.ts']),
    # The scorer must bind its output to the SOURCE RUN's label. Hardcoding
    # the constant back reproduces the shipped defect exactly — and survives
    # every fixture whose run label IS the constant, which is all of them
    # except the one regression test written to sit where they differ.
    # A definer-function exemption that matches on the ROLE alone quietly
    # exempts every function that role will ever be granted — the gate's
    # tripwire for a NEW definer RPC would never fire again.
    ('M123-definer-exemption-widens-by-role', 'src/servingSchemaGate.ts',
     "  return DECLARED_DEFINER_EXEMPTIONS.has(`${role} -> ${fn}`);",
     "  return role === 'service_role';",
     ['src/servingSchemaGate.test.ts']),
    ('M122-scored-label-minted-not-carried', 'src/scoring.ts',
     ('    // here survived — a latent misbinding, caught in review.\n    label: run.label,',
      "      recordType: 'scored_decision',\n      label: run.label,",
      "      recordType: 'participant_scorecard',\n      label: run.label,"),
     ("    // here survived — a latent misbinding, caught in review.\n    label: 'SMOKE_V0_NOT_A_COHORT',",
      "      recordType: 'scored_decision',\n      label: 'SMOKE_V0_NOT_A_COHORT',",
      "      recordType: 'participant_scorecard',\n      label: 'SMOKE_V0_NOT_A_COHORT',"),
     ['src/scoring.test.ts']),
    # --- The third review hold: the definer census itself --------------------
    # Keying the exemption on the bare name re-admits the reproduced defect:
    # every overload of a declared name — functions nobody has reviewed — reads
    # as exempt. Killed by the census-shape assertion (the semantics live in
    # the SQL; no fake can evaluate them) and, on a real catalog, by the
    # gate-conformance overload scenario.
    ('M124-definer-overloads-collapse-to-a-name', 'src/servingSchemaGate.ts',
     "                n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as fn,",
     "                n.nspname || '.' || p.proname as fn,",
     ['src/servingSchemaGate.test.ts']),
    # Reintroducing the row cap on the census re-admits the other half: an
    # undeclared function hiding behind 40 declared rows that sort ahead of it.
    ('M125-definer-census-capped-in-sql', 'src/servingSchemaGate.ts',
     '          order by 1, 2`,',
     '          order by 1, 2 limit 40`,',
     ['src/servingSchemaGate.test.ts']),
    # The same cap one layer up: a classification loop that stops at 40 rows
    # never sees the 41st. Killed by the 41-fake-row test, which sorts the
    # undeclared row exactly where the cut falls.
    ('M126-definer-census-capped-in-code', 'src/servingSchemaGate.ts',
     '      const present = new Set<string>();\n      for (const row of rows) {',
     '      const present = new Set<string>();\n      for (const row of rows.slice(0, 40)) {',
     ['src/servingSchemaGate.test.ts']),
    # --- Adversarial-pass hardening (workflow wj549fbc1) ---------------------
    # Dropping the search_path pin re-opens the false-RED the identity-args
    # census introduced: under a role default that excludes public, the twelve
    # custom-typed RPCs render as public.network and match no declared entry.
    # Killed by the GATE_STARTUP_OPTIONS unit test, and by the hostile-path
    # conformance scenario on a real database.
    ('M127-search-path-pin-dropped', 'src/servingSchemaGate.ts',
     'export const GATE_STARTUP_OPTIONS = `${READ_ONLY_STARTUP_OPTION} ${SEARCH_PATH_STARTUP_OPTION}`;',
     'export const GATE_STARTUP_OPTIONS = `${READ_ONLY_STARTUP_OPTION}`;',
     ['src/servingSchemaGate.test.ts']),
    # Negating the security-defining predicate is a TOTAL bypass — no definer
    # function is ever censused. Invisible to the unit fakes until the census
    # shape test pins the predicate positively AND against its negation.
    ('M128-prosecdef-predicate-negated', 'src/servingSchemaGate.ts',
     '            and p.prosecdef',
     '            and not p.prosecdef',
     ['src/servingSchemaGate.test.ts']),
    # The failure header must count the whole census, not the shown slice.
    # Undiscriminated by every one-violating-row fixture (the two counts
    # coincide); killed by the >20-row display-truncation test.
    ('M129-failure-header-counts-shown-not-all', 'src/servingSchemaGate.ts',
     '`${violating.length} executable as their owner: ${shown.join(\', \')}`',
     '`${shown.length} executable as their owner: ${shown.join(\', \')}`',
     ['src/servingSchemaGate.test.ts']),
# --- #92: retained provider response envelopes ----------------------------
# Every mutant below disables ONE stated guarantee of the retention change.
    # The enabling defect itself: with the received text unreachable, nothing
    # downstream can retain anything.
    ('M130-http-discards-the-received-body', 'src/providers/http.ts',
     "      return { status: response.status, json: JSON.parse(text) as unknown, bodyText: text };",
     "      return { status: response.status, json: JSON.parse(text) as unknown, bodyText: '' };",
     ['src/providers/responseEnvelope.test.ts']),
    # Byte fidelity. Killed only by a fixture whose received bytes differ from
    # its own JSON round trip -- NON_CANONICAL_BODY exists for exactly this.
    ('M131-envelope-stored-canonicalized', 'src/providers/responseEnvelope.ts',
     '  const body = redactSecrets(receivedBodyText);',
     '  const body = redactSecrets(JSON.stringify(JSON.parse(receivedBodyText)));',
     ['src/providers/responseEnvelope.test.ts']),
    # The digest must cover what is STORED. With no credential present,
    # redaction is the identity and this mutant is equivalent -- the credential
    # case is the only thing in the suite that discriminates it.
    ('M132-digest-taken-before-redaction', 'src/providers/responseEnvelope.ts',
     '    sha256: sha256Hex(body),',
     '    sha256: sha256Hex(receivedBodyText),',
     ['src/providers/responseEnvelope.test.ts']),
    ('M133-bytes-counts-characters', 'src/providers/responseEnvelope.ts',
     "    bytes: Buffer.byteLength(body, 'utf8'),",
     '    bytes: body.length,',
     ['src/providers/responseEnvelope.test.ts']),
    ('M134-digest-never-verified', 'src/providers/responseEnvelope.ts',
     "  if (sha256Hex(envelope.body) !== envelope.sha256) failures.push(ENVELOPE_VIOLATION.DIGEST);",
     '  if (false) failures.push(ENVELOPE_VIOLATION.DIGEST);',
     ['src/providers/responseEnvelope.test.ts', 'src/responseEnvelopeIntegrity.test.ts']),
    ('M135-byte-length-never-verified', 'src/providers/responseEnvelope.ts',
     "  if (Buffer.byteLength(envelope.body, 'utf8') !== envelope.bytes) {",
     '  if (false) {',
     ['src/providers/responseEnvelope.test.ts']),
    # An unfinished turn is a paid response and must retain its body too.
    ('M136-unfinished-turn-loses-its-envelope', 'src/runner.ts',
     '            responseEnvelope: error.responseEnvelope,',
     '            responseEnvelope: null,',
     ['src/runner.test.ts']),
    # The repair leg ONLY. A build that kept the initial envelope and dropped
    # the repair's would leave the ACCEPTED attempt unverifiable.
    ('M137-repair-envelope-dropped', 'src/records.ts',
     '      repair: result.repair === null ? null : attemptFields(result.repair),',
     '      repair: result.repair === null ? null : { ...attemptFields(result.repair), responseEnvelope: null },',
     ['src/responseEnvelopeIntegrity.test.ts']),
    # Rule 3d, the same-typed positional swap: each field carries the other's
    # value, with a correctly recomputed digest so nothing fails for a
    # bookkeeping reason. Compound, because the swap needs the seal imported.
    ('M138-answer-and-envelope-swapped', 'src/records.ts',
     ("import { EVIDENCE_ERA } from './providers/responseEnvelope.js';",
      '    answerText: attempt?.rawText ?? null,',
      '    responseEnvelope: attempt?.responseEnvelope ?? null,'),
     ("import { EVIDENCE_ERA, sealResponseEnvelope } from './providers/responseEnvelope.js';",
      '    answerText: attempt?.responseEnvelope?.body ?? null,',
      '    responseEnvelope: attempt?.rawText == null ? null : sealResponseEnvelope(attempt.rawText),'),
     ['src/responseEnvelopeIntegrity.test.ts']),
    ('M139-era-stamp-omitted', 'src/records.ts',
     '    evidenceEra: EVIDENCE_ERA,',
     '    evidenceEra: undefined,',
     ['src/responseEnvelopeIntegrity.test.ts']),
    # Rule 3k: the skip is an opt-out unless the skipped case is unreachable.
    ('M140-missing-envelope-always-skipped', 'src/scoring.ts',
     '        if (!preRetentionArchive && receivedProviderResponse(attempt)) {',
     '        if (false) {',
     ['src/responseEnvelopeIntegrity.test.ts']),
    # The legacy field name must still be read, or every archived run stops
    # being scoreable the moment the rename lands.
    #
    # Scored on the integrity suite ALONE, deliberately. scoring.test.ts also
    # reddens under this mutant -- its whole fixture corpus uses the legacy
    # name -- but it takes over 240s to do it: with every archived body reading
    # as absent, the run integrity check re-derives and re-reports across the
    # entire corpus, and the battery reported HUNG rather than a verdict.
    # Measured 2026-08-21: 4m40s and still running, against ~20s clean. The
    # discriminating case is the archived-parity one in the integrity suite,
    # which fails mutated in 15s and passes clean.
    ('M141-archived-answer-name-ignored', 'src/scoring.ts',
     '            answerText: response.attempt.answerText ?? response.attempt.rawResponse ?? null,',
     '            answerText: response.attempt.answerText ?? null,',
     ['src/responseEnvelopeIntegrity.test.ts']),
    # The reporting half: absence of an envelope must not be read as proof that
    # no search ran.
    ('M142-unavailable-backfilled-as-no-search', 'src/servingProjection.ts',
     "  if (searchAudit === null) return envelopeReplayable ? 'no_search_evidence' : 'unknown_unproven';",
     "  if (searchAudit === null) return 'no_search_evidence';",
     ['src/responseEnvelopeIntegrity.test.ts', 'src/servingProjection.test.ts']),
    # A tampered body is not evidence about the call it names, so the replay
    # must refuse it rather than extract from it.
    ('M143-replay-reads-a-tampered-body', 'src/searchAuditReplay.ts',
     '  if (envelopeVerificationFailures(envelope).length > 0) {',
     '  if (false) {',
     ['src/searchAuditReplay.test.ts']),

    # --- found by the adversarial pass, and SURVIVING before it -------------
    # Integrity is claimed for EVERY retained envelope, and on a repaired
    # decision the repair is the leg whose body backs the published forecast.
    # Every digest case tampered the initial leg, so verification could be
    # disabled for the repair alone and the whole suite stayed green.
    ('M144-repair-envelope-integrity-unchecked', 'src/scoring.ts',
     '      for (const failure of envelopeVerificationFailures(attempt.responseEnvelope)) {',
     "      for (const failure of leg === 'repair' ? [] : envelopeVerificationFailures(attempt.responseEnvelope)) {",
     ['src/responseEnvelopeIntegrity.test.ts']),
    # Rule 3k, the second half: sweep the predicate. `reachedProvider` is three
    # OR'd signals, and every fixture reaching the presence rule carried a
    # non-null answer text, so the other two disjuncts were dead and a build
    # consulting one signal exempted a leg whose answer had also been stripped.
    ('M145-presence-gate-reads-one-disjunct', 'src/scoring.ts',
     '        if (!preRetentionArchive && receivedProviderResponse(attempt)) {',
     '        if (!preRetentionArchive && attempt.answerText !== null) {',
     ['src/responseEnvelopeIntegrity.test.ts']),
    # Idempotence on its own output. Rule 4b: the suite always runs
    # credential-free (only the entry points call `loadDotEnv`), so redaction
    # was the identity and the test asserted seal(x) == seal(x). The state the
    # claim is about -- a credential present, as under `yarn smoke` -- was the
    # one never exercised.
    ('M146-seal-not-idempotent-on-own-output', 'src/providers/responseEnvelope.ts',
     '  const body = redactSecrets(receivedBodyText);',
     "  const body = receivedBodyText.includes('[REDACTED]')\n    ? `${redactSecrets(receivedBodyText)} `\n    : redactSecrets(receivedBodyText);",
     ['src/providers/responseEnvelope.test.ts']),
    # Neither name present must be REFUSED, not read as a null answer. Both
    # field names are optional so a file carries one or the other; a record
    # carrying neither parsed as `answerText: null` and every rule that reads
    # the answer went quiet.
    ('M147-neither-answer-name-required', 'src/scoring.ts',
     '    if (value.answerText === undefined && value.rawResponse === undefined) {',
     '    if (false) {',
     ['src/responseEnvelopeIntegrity.test.ts']),
    # The replay's two nulls. An envelope that is PRESENT but not well formed
    # was reported as `unavailable` at exit 0 -- the same conflation of "we
    # could not see" with "there was nothing to see" that #92 exists to remove.
    # The privacy claim: the envelope BODY reaches no published row. Scored by
    # publishing it, which is the only way to find out whether the marker scan
    # covers the surfaces it says it does (it scans the whole plan, not just the
    # attempt rows the envelope is nearest to).
    ('M149-envelope-body-published', 'src/servingProjection.ts',
     '    searchEvidenceStatus: searchEvidenceStatus(searchAudit, envelopeReplayable),',
     "    searchEvidenceStatus: searchEvidenceStatus(searchAudit, envelopeReplayable),\n    responseEnvelopeBody: (nested(leg, 'responseEnvelope') as { body?: string } | null)?.body ?? null,",
     ['src/responseEnvelopeIntegrity.test.ts']),
    ('M148-malformed-envelope-read-as-absent', 'src/searchAuditReplay.ts',
     "  if (read.kind === 'malformed') return { ...base, envelope: 'malformed' };",
     "  if (read.kind === 'malformed') return { ...base, envelope: 'unavailable' };",
     ['src/searchAuditReplay.test.ts']),

    # --- PR #109 round 2: the era redesign, the shared schema, the 2xx receipt
    # One schema, two readers (B1-b). The replay's own three `typeof` checks are
    # what the shared schema replaced: they accept an envelope carrying extra
    # keys, which the scorer refuses outright.
    ('M150-replay-keeps-its-own-loose-envelope-reader', 'src/searchAuditReplay.ts',
     ("  const parsed = responseEnvelopeSchema.safeParse(value);\n"
      "  if (!parsed.success) return { kind: 'malformed' };\n"
      "  return { kind: 'envelope', envelope: parsed.data };"),
     ("  const record = asRecord(value);\n"
      "  if (record === null) return { kind: 'malformed' };\n"
      "  const { body, sha256, bytes } = record;\n"
      "  if (typeof body !== 'string' || typeof sha256 !== 'string' || typeof bytes !== 'number') {\n"
      "    return { kind: 'malformed' };\n"
      "  }\n"
      "  return { kind: 'envelope', envelope: { body, sha256, bytes } };"),
     ['src/searchAuditReplay.test.ts', 'src/responseEnvelopeIntegrity.test.ts']),
    # The three schema rules, one mutant each. Each is killed only by the damage
    # case that isolates it -- an extra key, an upper-case digest, a fractional
    # byte count -- which is why the damage table has one boundary entry per rule
    # rather than one blunt "not an envelope" fixture.
    ('M151-envelope-schema-not-strict', 'src/providers/responseEnvelope.ts',
     "    bytes: z.number().int().nonnegative(),\n  })\n  .strict();",
     '    bytes: z.number().int().nonnegative(),\n  })\n  .passthrough();',
     ['src/providers/responseEnvelope.test.ts', 'src/searchAuditReplay.test.ts',
      'src/responseEnvelopeIntegrity.test.ts']),
    ('M152-digest-field-shape-unchecked', 'src/providers/responseEnvelope.ts',
     '    sha256: z.string().regex(/^[0-9a-f]{64}$/),',
     '    sha256: z.string(),',
     ['src/providers/responseEnvelope.test.ts', 'src/searchAuditReplay.test.ts',
      'src/responseEnvelopeIntegrity.test.ts']),
    ('M153-byte-count-shape-unchecked', 'src/providers/responseEnvelope.ts',
     '    bytes: z.number().int().nonnegative(),',
     '    bytes: z.number(),',
     ['src/providers/responseEnvelope.test.ts', 'src/searchAuditReplay.test.ts',
      'src/responseEnvelopeIntegrity.test.ts']),

    # B1 proper: the era redesign. The rule this replaces is the mutant --
    # deleting one optional field from a modern artifact turned presence off.
    ('M154-presence-gated-on-the-era-stamp-again', 'src/scoring.ts',
     '        if (!preRetentionArchive && receivedProviderResponse(attempt)) {',
     '        if (run.evidenceEra !== null && receivedProviderResponse(attempt)) {',
     ['src/responseEnvelopeIntegrity.test.ts']),
    # The conjunction, one clause per mutant. A build missing any one of the
    # three hands the exemption to an edit that leaves the other two intact.
    ('M155-archive-ignores-the-envelope-key', 'src/providers/responseEnvelope.ts',
     '  return run.legs.every((leg) => leg.rawResponse && !leg.answerText && !leg.responseEnvelope);',
     '  return run.legs.every((leg) => leg.rawResponse && !leg.answerText);',
     ['src/providers/responseEnvelope.test.ts', 'src/responseEnvelopeIntegrity.test.ts',
      'src/searchAuditReplay.test.ts']),
    ('M156-archive-ignores-the-modern-answer-name', 'src/providers/responseEnvelope.ts',
     '  return run.legs.every((leg) => leg.rawResponse && !leg.answerText && !leg.responseEnvelope);',
     '  return run.legs.every((leg) => !leg.responseEnvelope);',
     ['src/providers/responseEnvelope.test.ts', 'src/responseEnvelopeIntegrity.test.ts']),
    ('M157-archive-ignores-the-era-stamp', 'src/providers/responseEnvelope.ts',
     '  if (run.evidenceEraStamped) return false;',
     '  if (false) return false;',
     ['src/providers/responseEnvelope.test.ts']),
    # Presence, not value. `responseEnvelope: null` is a key a retaining build
    # wrote; reading it as absent was a measured bypass.
    ('M158-era-signals-read-value-not-presence', 'src/providers/responseEnvelope.ts',
     "    responseEnvelope: Object.hasOwn(record, 'responseEnvelope'),",
     "    responseEnvelope: record['responseEnvelope'] != null,",
     ['src/providers/responseEnvelope.test.ts', 'src/responseEnvelopeIntegrity.test.ts']),
    # The predicate is a property of the FILE. Reading one leg lets a hand-edit
    # downgrade every other leg and keep the exemption.
    ('M159-archive-decided-from-one-leg', 'src/scoring.ts',
     '    legs: archivedLegs(run).map((attempt) => attempt.archiveEra),',
     '    legs: archivedLegs(run).slice(0, 1).map((attempt) => attempt.archiveEra),',
     ['src/responseEnvelopeIntegrity.test.ts']),
    ('M160-replay-archive-decided-from-one-leg', 'src/searchAuditReplay.ts',
     '    legs: raw.map((entry) => archiveEraSignals(entry.attempt)),',
     '    legs: raw.slice(0, 1).map((entry) => archiveEraSignals(entry.attempt)),',
     ['src/searchAuditReplay.test.ts']),
    ('M161-replay-era-stamp-read-by-type', 'src/searchAuditReplay.ts',
     "      if (Object.hasOwn(record, 'evidenceEra')) evidenceEraStamped = true;",
     "      if (typeof record['evidenceEra'] === 'string') evidenceEraStamped = true;",
     ['src/searchAuditReplay.test.ts']),

    # B1-a: the replay must agree with the scorer about PRESENCE.
    ('M162-unretained-collapsed-into-unavailable', 'src/searchAuditReplay.ts',
     "    return { ...base, envelope: owed ? 'unretained' : 'unavailable' };",
     "    return { ...base, envelope: 'unavailable' };",
     ['src/searchAuditReplay.test.ts']),
    ('M163-unretained-does-not-block', 'src/searchAuditReplay.ts',
     "  unretained: 'unretained',",
     "  unretained: 'clean',",
     ['src/searchAuditReplay.test.ts']),
    ('M164-quiet-prints-every-leg', 'src/searchAuditReplay.ts',
     "      if (quiet ? !isBlockingState(leg.envelope) : leg.envelope === 'retained' && !leg.changed) continue;",
     "      if (!quiet && leg.envelope === 'retained' && !leg.changed) continue;",
     ['src/searchAuditReplay.test.ts']),
    ('M165-unreadable-file-passes-silently', 'src/searchAuditReplay.ts',
     ("      deps.log.line(`${file}: unreadable run file: ${error instanceof Error ? error.message : String(error)}`);\n"
      '      blocking += 1;'),
     ('      deps.log.line(`${file}: unreadable run file: ${error instanceof Error ? error.message : String(error)}`);\n'
      '      blocking += 0;'),
     ['src/searchAuditReplay.test.ts']),

    # B2: a 2xx is a receipt, and its body is retained.
    ('M166-2xx-receipt-not-counted', 'src/providers/responseEnvelope.ts',
     '    isSuccessStatus(signals.httpStatus) ||',
     '    false ||',
     ['src/providers/responseEnvelope.test.ts', 'src/responseEnvelopeIntegrity.test.ts',
      'src/searchAuditReplay.test.ts']),
    ('M167-2xx-receipt-bound-widened-to-4xx', 'src/providers/responseEnvelope.ts',
     '    isSuccessStatus(signals.httpStatus) ||',
     '    signals.httpStatus !== null ||',
     ['src/providers/responseEnvelope.test.ts']),
    ('M168-content-predicate-widened-to-the-status', 'src/providers/responseEnvelope.ts',
     ('export function reachedProviderByContent(signals: ReceiptSignals): boolean {\n'
      '  return (\n'
      '    signals.answerText !== null ||'),
     ('export function reachedProviderByContent(signals: ReceiptSignals): boolean {\n'
      '  return (\n'
      '    signals.httpStatus !== null ||\n'
      '    signals.answerText !== null ||'),
     ['src/providers/responseEnvelope.test.ts']),
    ('M169-http-discards-an-unparseable-2xx-body', 'src/providers/http.ts',
     '        sealResponseEnvelope(text),',
     '        null,',
     ['src/providers/responseEnvelope.test.ts']),
    ('M170-http-retains-a-non-2xx-body', 'src/providers/http.ts',
     '        redactAndTruncate(text, 2000),\n      );',
     '        redactAndTruncate(text, 2000),\n        sealResponseEnvelope(text),\n      );',
     ['src/providers/responseEnvelope.test.ts']),
    ('M171-runner-drops-the-http-error-envelope', 'src/runner.ts',
     '            responseEnvelope:\n              error instanceof ProviderHttpError ? error.responseEnvelope : null,',
     '            responseEnvelope: null,',
     ['src/responseEnvelopeIntegrity.test.ts']),

    # B1-c: exactly one answer name.
    ('M172-both-answer-names-accepted', 'src/scoring.ts',
     '    if (value.answerText !== undefined && value.rawResponse !== undefined) {',
     '    if (false) {',
     ['src/responseEnvelopeIntegrity.test.ts']),
    # Rule 3g-both: a rule written "refuse when they DIFFER" agrees with the
    # shipped rule on the differing fixture and disagrees on the byte-equal one.
    # Only the byte-equal fixture can kill this.
    ('M173-both-names-refused-only-when-they-differ', 'src/scoring.ts',
     '    if (value.answerText !== undefined && value.rawResponse !== undefined) {',
     '    if (value.answerText !== undefined && value.rawResponse !== undefined && value.answerText !== value.rawResponse) {',
     ['src/responseEnvelopeIntegrity.test.ts']),

    # --- the review round after B1/B2 ---------------------------------------
    # A body that dropped mid-read is a TRANSPORT failure. Reporting the header
    # status made an ordinary network event a 2xx receipt owing an envelope
    # that cannot exist, which refuses the whole run file.
    ('M174-http-reports-the-header-status-on-a-dropped-body', 'src/providers/http.ts',
     '        0,\n        `response body read failed:',
     '        response.status,\n        `response body read failed:',
     ['src/providers/responseEnvelope.test.ts', 'src/responseEnvelopeIntegrity.test.ts']),
    # THREE receipt carriers, because one was one edit: nulling `httpStatus` on
    # a contentless leg switched the envelope requirement back off.
    ('M175-receipt-ignores-the-prose-status', 'src/providers/responseEnvelope.ts',
     '    isSuccessStatus(statusFromErrorDetail(signals.errorDetail)) ||',
     '    false ||',
     ['src/providers/responseEnvelope.test.ts', 'src/responseEnvelopeIntegrity.test.ts',
      'src/searchAuditReplay.test.ts']),
    ('M176-prose-status-not-bounded-to-2xx', 'src/providers/responseEnvelope.ts',
     '    isSuccessStatus(statusFromErrorDetail(signals.errorDetail)) ||',
     '    statusFromErrorDetail(signals.errorDetail) !== null ||',
     ['src/providers/responseEnvelope.test.ts', 'src/searchAuditReplay.test.ts']),
    # Anchored: the leading clause is this call's own status, and a later
    # "returned HTTP 200" is a body the provider quoted back.
    ('M177-prose-status-read-unanchored', 'src/providers/responseEnvelope.ts',
     "  const match = /^\\S+ returned HTTP (\\d{1,3}):/.exec(errorDetail);",
     "  const match = /\\S+ returned HTTP (\\d{1,3}):/.exec(errorDetail);",
     ['src/providers/responseEnvelope.test.ts']),
    ('M178-receipt-ignores-a-deleted-status-key', 'src/providers/responseEnvelope.ts',
     '    !signals.httpStatusRecorded',
     '    false',
     ['src/providers/responseEnvelope.test.ts', 'src/responseEnvelopeIntegrity.test.ts',
      'src/searchAuditReplay.test.ts']),
    ('M179-scorer-assumes-the-status-key-is-there', 'src/scoring.ts',
     '            httpStatusRecorded: recordsHttpStatus(rawLegs.attempt),',
     '            httpStatusRecorded: true,',
     ['src/responseEnvelopeIntegrity.test.ts']),
    # The scorer's OTHER install site for the era stamp. Every deletion-table
    # row but one deletes the stamp, so a build reading the legs alone answered
    # all of them correctly and this survived the whole suite.
    ('M180-scorer-ignores-the-era-stamp', 'src/scoring.ts',
     '    evidenceEraStamped: run.evidenceEra !== null,',
     '    evidenceEraStamped: false,',
     ['src/responseEnvelopeIntegrity.test.ts']),
    # The replay must read the pre-#92 answer name as a receipt, or every
    # archived leg in a file the archive predicate refuses is exempted.
    ('M181-replay-ignores-the-archived-answer-name', 'src/searchAuditReplay.ts',
     "    answerText: text(attempt['answerText']) ?? text(attempt['rawResponse']),",
     "    answerText: text(attempt['answerText']),",
     ['src/searchAuditReplay.test.ts']),
    # Presence is not replayability: a retained HTML error page verifies against
    # its own digest and supports no re-derivation, so publishing the provable
    # negative `no_search_evidence` for it is a claim nothing can check.
    ('M182-projection-reads-envelope-presence-only', 'src/servingProjection.ts',
     "  const envelopeReplayable = envelope !== null && parsesAsJson(str(envelope, 'body'));",
     '  const envelopeReplayable = envelope !== null;',
     ['src/responseEnvelopeIntegrity.test.ts', 'src/servingProjection.test.ts']),
    # --- Execution surface, capability-gated (indexer migration 079) ---------
    # The expected surface must widen ONLY when the schema reports capability 4.
    # Always widening is not a cosmetic over-statement: has_table_privilege
    # casts to regclass, so naming a table that does not exist raises 42P01 and
    # takes the whole statement with it. Measured against a real pre-079
    # database, this mutant turns the privilege grid and the browser-key check
    # red with `relation "public.benchmark_cohort_wallets" does not exist` —
    # two decisive failures about a schema that is perfectly fine.
    ('M183-execution-surface-always-expected', 'src/servingSchemaGate.ts',
     '  return version >= EXECUTION_SURFACE_CAPABILITY',
     '  return true',
     ['src/servingSchemaGate.test.ts']),
    # ...and the other direction: never widening leaves the three tables
    # outside the projection, so the reach check reports them as relations this
    # role should not touch on every post-079 database.
    ('M184-execution-surface-never-expected', 'src/servingSchemaGate.ts',
     '  return version >= EXECUTION_SURFACE_CAPABILITY',
     '  return false',
     ['src/servingSchemaGate.test.ts']),
    # --- The cohort-scalar scoring run (benchmark_scoring_runs) --------------
    # The publication brake. Until the drift CTE existed, a republish flipping
    # ranking_allowed from false to true reported `duplicate` -- success -- and
    # left the stored row saying false; measured on PostgreSQL 17.10. The row
    # is insert-once with no UPDATE grant, so whatever lands is what a public
    # read path serves forever.
    ('M185-scoring-run-insert-not-gated-on-drift', 'src/servingStore.ts',
     ('    from input\n   where not exists (select 1 from drift)',),
     ('    from input',),
     ['src/servingStore.test.ts']),
    # A name+flag PAIR leaving the comparison keeps the two unnest arrays equal
    # in length, so the cardinality check cannot see it -- only holding the
    # drift names against the INSERT list can.
    ('M186-ranking-brake-leaves-the-drift-comparison', 'src/servingStore.ts',
     ("                 'scoringRun.rankingAllowed','scoringRun.rankingReason',",
      '                 r.ranking_allowed          is distinct from input.ranking_allowed,\n'),
     ("                 'scoringRun.rankingReason',", ''),
     ['src/servingStore.test.ts']),
    # A drift NAME labelling another column's comparison: the set stays right,
    # the arrays stay parallel, and the operator flipping the brake is told the
    # wrong field moved.
    ('M187-scoring-run-drift-name-misattributed', 'src/servingStore.ts',
     ('           array[r.eligible                 is distinct from input.eligible,\n'
      '                 r.scored                   is distinct from input.scored,',),
     ('           array[r.scored                   is distinct from input.scored,\n'
      '                 r.eligible                 is distinct from input.eligible,',),
     ['src/servingStore.test.ts']),
    # The drift check without the lock reads a snapshot taken before the
    # statement began, so a concurrent writer's different row is invisible and
    # absorbed as `duplicate`. Measured elsewhere in this file as 58 of 100
    # races writing anyway; a drift check without the lock LOOKS like a
    # guarantee and is not one.
    ('M188-scoring-run-not-serialized', 'src/servingStore.ts',
     ('    return this.publish(SCORING_RUN_SQL, () => scoringRunPayload(run), true);',),
     ('    return this.publish(SCORING_RUN_SQL, () => scoringRunPayload(run));',),
     ['src/servingStore.test.ts']),
    # `eligible` is the OPPORTUNITY denominator -- supplied markets over
    # dispatched arm-games, so an arm that failed stays in it. Counting picks
    # instead publishes coverage computed over successes only, which is the
    # failure the run publisher's own contract names first.
    ('M189-eligible-counts-picks-not-opportunities', 'src/scoredProjection.ts',
     ('    eligible += artifact.eligibleMarkets;',),
     ('    eligible += artifact.decisions.length;',),
     ['src/scoredProjection.test.ts']),
    # `schedule_held_out` is what the reschedule tag REMOVED (tagged AND
    # carrying a value), not the raw stratum size. Taking the raw size
    # double-counts every pick that is both tagged and already refused, so the
    # coverage columns stop accounting for the picks. Only a fixture carrying
    # such a pick can tell the two readings apart.
    ('M190-held-out-is-the-raw-stratum-tag', 'src/scoredProjection.ts',
     ('        refused += 1;\n        refusalReasons[decision.unscoredReason] =',),
     ('        refused += 1;\n        if (!decision.inPrimaryStratum) scheduleHeldOut += 1;\n'
      '        refusalReasons[decision.unscoredReason] =',),
     ['src/scoredProjection.test.ts']),
    # A pick in no bucket folded into silence. `unscoredReason === null` implies
    # a primary value on every path the scorer can take, so a pick with neither
    # means the file is not its output -- and the scorer models the same
    # residual itself, calling it `unexplained`.
    ('M191-unexplained-picks-folded-away', 'src/scoredProjection.ts',
     ('  const unexplained = picks - scored - refused - scheduleHeldOut;',),
     ('  const unexplained = 0;',),
     ['src/scoredProjection.test.ts']),
    # The gate holds the artifact to its OWN declared coverage. Without it, a
    # meta spliced from another pass -- or records edited under a meta that was
    # not -- becomes the cohort coverage a public read path serves.
    ('M192-declared-coverage-unchecked', 'src/scoredProjection.ts',
     ("    ['scheduleChangedExcluded', meta.scheduleChangedExcluded, heldOut],\n"
      '  ] as const) {\n'
      '    if (declared !== derived) {',),
     ("    ['scheduleChangedExcluded', meta.scheduleChangedExcluded, heldOut],\n"
      '  ] as const) {\n'
      '    if (false) {',),
     ['src/scoredProjection.test.ts']),
    # One cohort per row, because (cohort, policy version) IS the key. A mixed
    # set would publish one cohort's numbers under the other's name, and the
    # write could not tell: the key it lands on is whichever header was read
    # first.
    ('M193-cohort-coherence-unchecked', 'src/scoredProjection.ts',
     ('    if (header.cohortId !== first.cohortId) {',),
     ('    if (false) {',),
     ['src/scoredProjection.test.ts']),
    # The same artifact supplied twice doubles every count, which is what
    # naming a file and its copy, or two overlapping globs, actually does.
    ('M194-duplicate-artifact-unchecked', 'src/scoredProjection.ts',
     ('    if (runIds.has(header.runId)) {',),
     ('    if (false) {',),
     ['src/scoredProjection.test.ts']),
    # The default brake OPENS. `ranking_allowed` decides whether a public read
    # path may order a leaderboard at all, and the row is insert-once, so a
    # default that opens cannot be taken back through the publisher.
    ('M195-default-ranking-brake-opens', 'src/scoredProjection.ts',
     ("  allowed: false,\n  reason: 'label: watch-v0 pending operator publication decision',",),
     ("  allowed: true,\n  reason: 'label: watch-v0 pending operator publication decision',",),
     ['src/scoredProjection.test.ts', 'src/projectScoresMain.test.ts']),
    # ...and the same brake, one layer up: an argv the parser does not
    # understand must leave the gate shut rather than open it.
    ('M196-cli-ranking-flag-inverted', 'src/projectScoresMain.ts',
     ("    allowed: argv.includes('--ranking-allowed'),",),
     ("    allowed: !argv.includes('--ranking-allowed'),",),
     ['src/projectScoresMain.test.ts']),
    # The cohort pass must see EVERY file the command was given -- the row is a
    # sum across them, and a pass over one file of a fifteen-game cohort
    # publishes one game's coverage as the whole day's.
    ('M197-cohort-pass-sees-one-file', 'src/projectRunMain.ts',
     ('        failed += await deps.finish(serving.port, files, deps.log);',),
     ('        failed += await deps.finish(serving.port, files.slice(0, 1), deps.log);',),
     ['src/projectScoresMain.test.ts']),
    # ...and its failures must reach the exit code. This command exists only to
    # publish, so a coverage row that did not land is its failure.
    ('M198-cohort-pass-failures-swallowed', 'src/projectRunMain.ts',
     ('        failed += await deps.finish(serving.port, files, deps.log);',),
     ('        await deps.finish(serving.port, files, deps.log);',),
     ['src/projectScoresMain.test.ts']),
    # The manifest a cohort row cites must be order-independent: the shell's
    # glob order is not a property of the cohort, and two invocations over the
    # same files must produce the same digest and the same path list.
    ('M199-manifest-not-sorted', 'src/servingPublisher.ts',
     ('    .sort();\n  return {\n    sourcePath: [...names].sort().join(\' \'),',),
     ('    ;\n  return {\n    sourcePath: [...names].join(\' \'),',),
     ['src/servingPublisher.test.ts']),
    # A file the scored gate refused must be EXCLUDED from the cohort AND
    # reported -- its picks are not in the projection either, so counting it
    # would publish a denominator for rows nobody can look up, and dropping it
    # silently would let the command exit 0 on a partial cohort.
    ('M200-refused-artifact-silently-dropped', 'src/servingPublisher.ts',
     ('      tally.skipped.push(`no scoring run: ${reason} is not publishable`);',),
     ('      // dropped',),
     ['src/servingPublisher.test.ts']),
    # --- The two PR #114 review blockers (Hermes, exact head 2bc3999) --------
    # BLOCKER 1a: the cohort row is written even though a file did not publish
    # in full. The row is insert-once, so the partial row is the one a read
    # path serves and the CORRECT set is refused against it afterwards; a
    # non-zero exit does not undo a durable row. Reproduced by the reviewer and
    # again here before the guard existed.
    ('M201-cohort-row-written-after-a-partial-pass', 'src/projectRunMain.ts',
     ('      if (failed === 0) {',),
     ('      if (true) {',),
     ['src/projectScoresMain.test.ts']),
    # BLOCKER 1b: the same hole one layer down — excluding the unpublishable
    # artifact and publishing a row from the survivors. Measured before the
    # fix: one valid artifact beside one refused artifact published
    # `eligible=3 scored=1 rankingAllowed=true`.
    ('M202-partial-set-still-publishes-a-cohort-row', 'src/servingPublisher.ts',
     ('  if (unreadable.length > 0) {',),
     ('  if (false) {',),
     ['src/servingPublisher.test.ts']),
    # The two phases must run off ONE parse. A build that goes back to disk for
    # the cohort row can summarise different bytes than the scores cited.
    ('M203-cohort-phase-rereads-from-disk', 'src/servingPublisher.ts',
     ('        const snapshot = accepted.get(file);',),
     ('        const reread = readScoredArtifact(file);\n'
      '        const snapshot = reread.ok\n'
      '          ? { file, artifact: reread.artifact, source: reread.source }\n'
      '          : undefined;',),
     ['src/servingPublisher.test.ts']),
    # BLOCKER 2a: scorecards without identity are an anonymous bag of numbers,
    # so a duplicate silently substitutes for a dispatched-but-scoreless arm and
    # its opportunities leave the denominator — survivor bias, which is the one
    # thing `eligible` exists to prevent.
    ('M204-duplicate-scorecards-admitted', 'src/scoredProjection.ts',
     ('    if (scorecards.has(parsed.data.participantId)) {',),
     ('    if (false) {',),
     ['src/scoredProjection.test.ts']),
    # BLOCKER 2b: a participant with picks and no scorecard leaves a hole in the
    # denominator that nothing else can see.
    ('M205-denominator-missing-an-arm-admitted', 'src/scoredProjection.ts',
     ('      if (carried.has(decision.participantId)) continue;',),
     ('      if (true) continue;',),
     ['src/scoredProjection.test.ts']),
    # ...and the scorecard's own count must answer to the records beside it,
    # or it is a number nothing corroborates.
    # A COUNT is exactly what a substitution preserves. Without set equality
    # against the roster the run covered, a scoreless arm's scorecard can be
    # replaced by one carrying an unused identity: no duplicate, the declared
    # count intact, reconciles to zero, and its opportunities leave the
    # denominator. Measured before the roster existed — eligible 6 became 4.
    ('M208-scorecard-roster-unbound', 'src/scoredProjection.ts',
     ('    if (declared.length !== carriedIds.length ||\n'
      '        declared.some((id, index) => id !== carriedIds[index])) {',),
     ('    if (false) {',),
     ['src/scoredProjection.test.ts']),
    # A scorecard for a dispatched-but-scoreless arm is the one with nothing in
    # the file to compare against, so reconciling over the DECISIONS skips it.
    # A reviewer found such a scorecard declaring primaryScoreable = 7 accepted.
    ('M207-scoreless-arm-scorecard-unreconciled', 'src/scoredProjection.ts',
     ('  for (const [participantId, declared] of scorecards) {\n'
      '    const derived = scoreableByParticipant.get(participantId) ?? 0;',),
     ('  for (const [participantId, derived] of scoreableByParticipant) {\n'
      '    const declared = scorecards.get(participantId) ?? derived;',),
     ['src/scoredProjection.test.ts']),
    ('M206-scorecard-count-unreconciled', 'src/scoredProjection.ts',
     ('    const derived = scoreableByParticipant.get(participantId) ?? 0;\n'
      '    if (declared !== derived) {',),
     ('    const derived = scoreableByParticipant.get(participantId) ?? 0;\n'
      '    if (false) {',),
     ['src/scoredProjection.test.ts']),

    # --- picksMain.ts: one pass over every open game -------------------------
    ('M209-a-final-pick-is-asked-again', 'src/picksMain.ts',
     "  if (file?.status === 'final') return tell({ pick, done: 'final already', file });\n",
     '',
     ['src/picksEveryGame.test.ts']),
    ('M210-a-started-game-is-asked', 'src/picksMain.ts',
     ('      if (world.clock() >= startsAt) return;\n', '    if (world.clock() >= game.startsAt) continue;\n'),
     ('', ''),
     ['src/picksEveryGame.test.ts']),
    ('M211-a-start-between-two-picks-is-not-seen', 'src/picksMain.ts',
     '      if (world.clock() >= startsAt) return;\n',
     '',
     ['src/picksEveryGame.test.ts']),
    ('M212-a-pass-beside-another-goes-on', 'src/byHandPass.ts',
     "  if (lock === 'busy') throw new AnotherPass();\n",
     "  if (lock === 'busy') return { release: () => undefined };\n",
     ['src/picksEveryGame.test.ts', 'src/recordEntries.test.ts']),
    ('M213-a-cut-off-pass-forgets-what-is-final', 'src/pickPlacement.ts',
     'saved: saves(placement.picks, file) };',
     'saved: true };',
     ['src/picksEveryGame.test.ts']),
    ('M214-a-setting-is-printed-on-stdout', 'src/byHandPass.ts',
     'out: (line: string) => world.out(namingSettings(names, line))',
     'out: (line: string) => world.out(line)',
     ['src/picksEveryGame.test.ts']),
    ('M215-a-setting-is-printed-on-stderr', 'src/byHandPass.ts',
     'err: (line: string) => world.err(namingSettings(names, line))',
     'err: (line: string) => world.err(line)',
     ['src/picksEveryGame.test.ts']),
    ('M216-one-game-stops-the-others', 'src/picksMain.ts',
     '      fail(gameName(game.gameId), whyOf(error));',
     '      throw error;',
     ['src/picksEveryGame.test.ts']),
    ('M217-one-pick-stops-the-others', 'src/picksMain.ts',
     '        fail(decisionOf(pick), whyOf(error));',
     '        throw error;',
     ['src/picksEveryGame.test.ts']),
    ('M218-games-are-taken-as-they-are-listed', 'src/publicBoard.ts',
     '[...games.values()].sort((a, b) => a.startsAt - b.startsAt)',
     '[...games.values()]',
     ['src/picksEveryGame.test.ts']),
    ('M219-every-pick-is-printed-at-every-pass', 'src/picksMain.ts',
     '    if (isNew || hasChanged(report)) world.out(jsonLine(report));',
     '    world.out(jsonLine(report));',
     ['src/picksEveryGame.test.ts']),
    ('M220-a-failure-that-lasts-is-said-at-every-pass', 'src/passFailures.ts',
     '    return isNew;',
     '    return true;',
     ['src/picksEveryGame.test.ts']),
    ('M221-every-game-is-decided-from-the-first-read', 'src/picksMain.ts',
     ('async function overOpenGames(',
      '  for (const game of games) {\n',
      '      const read = await readOpenGame(boardUrl(), game);\n'),
     ('const early = new Map<unknown, Awaited<ReturnType<typeof readOpenGame>>>();\n'
      'async function overOpenGames(',
      '  for (const game of games) early.set(game, await readOpenGame(boardUrl(), game));\n'
      '  for (const game of games) {\n',
      '      const read = early.get(game)!;\n'),
     ['src/picksEveryGame.test.ts']),
    ('M222-a-pass-with-no-endpoints-goes-on', 'src/picksMain.ts',
     '  if (missing.length > 0) throw new PassStopped(',
     '  if (missing.length > 2) throw new PassStopped(',
     ['src/picksEveryGame.test.ts']),
    ('M223-another-ending-under-the-same-status-is-not-said', 'src/picksMain.ts',
     'placed.file.status !== before.status || isNewEnding(before, placed.ending);',
     'placed.file.status !== before.status;',
     ['src/picksEveryGame.test.ts']),
    ('M224-a-run-that-was-cut-off-counts-as-ended', 'src/pickFile.ts',
     'ask?.answered === true ? ask.endings.at(-1) : undefined;',
     'ask?.endings.at(-1);',
     ['src/picksEveryGame.test.ts']),

    ('M225-no-answer-takes-a-default-side', 'src/keptAnswer.ts',
     '    if (answer === null) return noBet(NO_ANSWER);',
     '    const open = offerOf(game, market);\n'
     '    if (answer === null && open.offered) {\n'
     "      return { ...named, block, kind: 'bet', side: SIDES_OF_MARKET[market][0], lineTicks: open.line.lineTicks, line: open.line };\n"
     '    }\n'
     '    if (answer === null) return noBet(NO_ANSWER);',
     ['src/picksFromAnswers.test.ts']),
    ('M226-no-answer-takes-the-rules', 'src/picksMain.ts',
     '    if (model !== undefined) return decideFromAnswers(home, model, game, block);',
     '    if (model !== undefined) {\n'
     '      const kept = decideFromAnswers(home, model, game, block);\n'
     '      const ruled = decideBaselines(game, block).map((decision) => ({ ...decision, entrant: model }));\n'
     "      return kept.map((own) => (own.kind === 'bet' ? own : (ruled.find(({ market }) => market === own.market) ?? own)));\n"
     '    }',
     ['src/picksFromAnswers.test.ts']),
    ('M227-any-line-is-bet', 'src/keptAnswer.ts',
     '    if (lineTicks !== answer.lineTicks) return',
     '    if (false) return',
     ['src/picksFromAnswers.test.ts']),
    ('M228-any-side-fits', 'src/keptAnswerForm.ts',
     'side === null || isSideOf(market, side)',
     'true',
     ['src/picksFromAnswers.test.ts']),
    ('M229-any-market-is-the-leagues', 'src/pickName.ts',
     "[sideMarketOf(league), 'total']",
     "['moneyline', 'spread', 'total']",
     ['src/picksFromAnswers.test.ts']),
    ('M230-plain-run-places-the-models', 'src/picksMain.ts',
     '    return decideBaselines(game, block).filter(({ entrant }) => entrants.includes(entrant));',
     '    return [\n'
     '      ...decideBaselines(game, block).filter(({ entrant }) => entrants.includes(entrant)),\n'
     '      ...MODEL_ENTRANTS.flatMap((entrant) => decideFromAnswers(home, entrant, game, block)),\n'
     '    ];',
     ['src/picksFromAnswers.test.ts']),
    ('M231-plain-run-reads-an-answer', 'src/picksMain.ts',
     '    return decideBaselines(game, block).filter(({ entrant }) => entrants.includes(entrant));',
     '    for (const entrant of entrants) decideFromAnswers(home, entrant, game, block);\n'
     '    return decideBaselines(game, block).filter(({ entrant }) => entrants.includes(entrant));',
     ['src/picksFromAnswers.test.ts']),
    ('M232-trials-are-read', 'src/keptAnswer.ts',
     '    const answer = readNamed(answersFolder(home), { entrant, game: game.gameId, market }, keptAnswerSchema);',
     '    const pick = { entrant, game: game.gameId, market };\n'
     '    const answer =\n'
     "      readNamed(answersFolder(home), pick, keptAnswerSchema) ?? readNamed(answersFolder(home).replace(/answers$/, 'trials'), pick, keptAnswerSchema);",
     ['src/picksFromAnswers.test.ts']),
    ('M233-an-answer-is-written', 'src/keptAnswer.ts',
     ("import { readNamed, type Decision } from './pickFile.js';",
      '    const offer = offerOf(game, market);'),
     ("import { replaceFile } from './durableFile.js';\nimport { pickPath, readNamed, type Decision } from './pickFile.js';",
      '    replaceFile(pickPath(answersFolder(home), { entrant, game: game.gameId, market }), JSON.stringify(answer));\n'
      '    const offer = offerOf(game, market);'),
     ['src/picksFromAnswers.test.ts']),
    ('M234-a-providers-key-is-handed-on', 'src/takeRun.ts',
     "const HANDED_ON = ['POLYGON_RPC_URL', 'OSPEX_COURIER_URL'] as const;",
     "const HANDED_ON = ['POLYGON_RPC_URL', 'OSPEX_COURIER_URL', 'ANTHROPIC_API_KEY'] as const;",
     ['src/picksFromAnswers.test.ts']),
    ('M235-a-providers-call-is-brought-in', 'src/picksMain.ts',
     "import { HANDED_ON, RUN_LIMIT_MS } from './takeRun.js';",
     "import './providers/http.js';\nimport { HANDED_ON, RUN_LIMIT_MS } from './takeRun.js';",
     ['src/picksFromAnswers.test.ts']),
    ('M236-a-fixed-pick-is-decided-anew', 'src/picksMain.ts',
     "    if (file === 'unreadable' || file.status === 'fixed') settled.add(decisionOf(pick));",
     "    if (file === 'unreadable') settled.add(decisionOf(pick));",
     ['src/picksFromAnswers.test.ts']),
    ('M237-a-final-pick-is-run-again', 'src/picksMain.ts',
     "  if (file?.status === 'final') return",
     '  if (false) return',
     ['src/picksFromAnswers.test.ts']),
    ('M238-any-version-is-read', 'src/keptAnswerForm.ts',
     'version: z.literal(KEPT_ANSWER_VERSION)',
     'version: z.string()',
     ['src/picksFromAnswers.test.ts']),
    ('M239-a-file-may-name-another-pick', 'src/pickFile.ts',
     'read.success && decisionOf(read.data) === decisionOf(pick)',
     'read.success',
     ['src/picksFromAnswers.test.ts']),
    ('M240-a-providers-key-does-not-stop-picks', 'src/picksMain.ts',
     "    refuseProviderKeys('picks');\n",
     '',
     ['src/picksFromAnswers.test.ts']),
    ('M241-a-providers-key-is-in-the-refusal', 'src/byHandPass.ts',
     "${held.join(', ')}",
     "${held.map(envValue).join(', ')}",
     ['src/picksFromAnswers.test.ts']),
    ('M242-every-open-game-places-the-models', 'src/picksMain.ts',
     'passOver({ game: game.gameId, entrants: BASELINE_RULES_PARTICIPANTS }',
     'passOver({ game: game.gameId, entrants: NAMED_ENTRANTS }',
     ['src/picksFromAnswers.test.ts']),
    ('M243-a-providers-key-does-not-stop-every-open-game', 'src/picksMain.ts',
     "    refuseProviderKeys('picks');\n",
     "    if (!argv.includes(`--${EVERY_OPEN_GAME}`)) refuseProviderKeys('picks');\n",
     ['src/picksFromAnswers.test.ts']),
    ('M244-a-market-of-another-league-is-asked', 'src/pickName.ts',
     "[sideMarketOf(league), 'total']",
     "['moneyline', 'spread', 'total']",
     ['src/ask.test.ts']),
    ('M245-half-a-market-is-asked', 'src/publicBoard.ts',
     'side === undefined || !side.complete || !side.levels.shown',
     'side === undefined || !side.levels.shown',
     ['src/picks.test.ts']),
    ('M246-a-field-more-is-sent', 'src/gameInput.ts',
     '    league,\n',
     '    league,\n'
     '    game: game.gameId,\n',
     ['src/ask.test.ts']),
    ('M247-the-input-tells-the-entrant', 'src/askMain.ts',
     'input: gameInput(planned, asked), at, trial };',
     "input: gameInput(planned, asked).replace('\"none\"', JSON.stringify(entrant.entrant)), at, trial };",
     ['src/ask.test.ts']),
    ('M248-a-prompt-is-tidied', 'src/promptFile.ts',
     'sha256: sha256Hex(text), text };',
     'sha256: sha256Hex(text), text: text.trimEnd() };',
     ['src/ask.test.ts']),
    ('M249-the-sha-is-of-other-bytes', 'src/promptFile.ts',
     'sha256: sha256Hex(text)',
     "sha256: sha256Hex(text.replaceAll('\\r\\n', '\\n'))",
     ['src/ask.test.ts']),
    ('M250-a-draft-passes-for-a-prompt', 'src/promptFile.ts',
     'isDraft: !SCORED.test(version)',
     'isDraft: false',
     ['src/ask.test.ts']),
    ('M251-an-answered-market-is-asked-again', 'src/askMain.ts',
     'else if (home !== null && isThere(',
     'else if (false && isThere(',
     ['src/ask.test.ts', 'src/askKeep.test.ts']),
    ('M252-a-trial-heeds-the-kept-answers', 'src/askMain.ts',
     'const home = trial ? null', 
     'const home = prompt.isDraft ? null',
     ['src/ask.test.ts']),
    ('M253-a-providers-call-is-brought-into-ask', 'src/askMain.ts',
     'import { plannedGame, readListed,',
     "import './providers/http.js';\nimport { plannedGame, readListed,",
     ['src/ask.test.ts']),
    ('M254-take-is-brought-into-ask', 'src/askMain.ts',
     'import { plannedGame, readListed,',
     "import './takeRun.js';\nimport { plannedGame, readListed,",
     ['src/ask.test.ts']),
    ('M255-show-writes-a-file', 'src/askMain.ts',
     ("import { statSync } from 'node:fs';",
      '  world.out(input);\n'),
     ("import { statSync, writeFileSync } from 'node:fs';",
      '  world.out(input);\n'
     '  const home = agentsHome();\n'
     '  if (home !== null) writeFileSync(`${home}/shown.json`, input);\n'),
     ['src/ask.test.ts']),
    ('M256-more-is-asked-of-the-network', 'src/askMain.ts',
     '  const { game, block } = read;\n',
     '  await readListed(id);\n'
     '  const { game, block } = read;\n',
     ['src/ask.test.ts']),
    ('M257-a-started-game-is-asked-by-a-model', 'src/plannedGame.ts',
     'start <= now;',
     'start < now;',
     ['src/ask.test.ts']),
    ('M258-a-draft-is-kept-as-an-answer', 'src/askMain.ts',
     'trial: args.trial || prompt.isDraft };',
     'trial: args.trial };',
     ['src/askKeep.test.ts']),
    ('M259-a-trial-is-kept-as-an-answer', 'src/askMain.ts',
     'trial: args.trial || prompt.isDraft };',
     'trial: prompt.isDraft };',
     ['src/askKeep.test.ts']),
    ('M260-an-answer-with-a-fault-is-kept', 'src/modelAnswer.ts',
     'return read.success && faults.length === 0 ? { faults: []',
     'return read.success ? { faults: []',
     ['src/askKeep.test.ts']),
    ('M261-a-field-that-is-there-twice-passes', 'src/modelAnswer.ts',
     'if (fieldsWritten(body) !== fieldsIn(parsed)) faults',
     'if (false) faults',
     ['src/askKeep.test.ts']),
    ('M262-a-field-more-is-dropped-and-not-named', 'src/modelAnswer.ts',
     'const pickForm = (market: MarketKey) =>\n  z.strictObject({',
     'const pickForm = (market: MarketKey) =>\n  z.object({',
     ['src/askKeep.test.ts']),
    ('M263-a-side-of-another-market-passes', 'src/modelAnswer.ts',
     'z.enum(SIDES_OF_MARKET[market])',
     "z.enum(['home', 'away', 'over', 'under'])",
     ['src/askKeep.test.ts']),
    ('M264-a-file-is-written-over', 'src/durableFile.ts',
     ('    linkSync(beside, path);\n', '    unlinkSync(beside);\n'),
     ('    renameSync(beside, path);\n', ''),
     ['src/askKeep.test.ts']),
    ('M265-a-file-is-written-where-it-stands', 'src/durableFile.ts',
     '    linkSync(beside, path);\n',
     '    linkSync(beside, path);\n    writeFlushed(path, text);\n',
     ['src/askKeep.test.ts']),
    ('M266-a-kept-answer-names-another-record', 'src/publicRecord.ts',
     'record: { file, sha256 },',
     'record: { file, sha256: record.prompt.sha256 },',
     ['src/askKeep.test.ts']),
    ('M267-a-prompt-is-sent-changed', 'src/ask.ts',
     'textOf(prompt.text)',
     'textOf(prompt.text.trim())',
     ['src/askKeep.test.ts']),
    ('M268-another-input-is-sent-than-is-shown', 'src/ask.ts',
     'textOf(input)]',
     'textOf(JSON.stringify(JSON.parse(input)))]',
     ['src/askKeep.test.ts']),
    ('M269-an-answers-text-moves-the-cursor', 'src/console.ts',
     ".replace(/[^\\x20-\\x7e]+/g, ' ')",
     '',
     ['src/askKeep.test.ts']),
    ('M270-a-kept-file-is-written-through-its-second-name', 'src/durableFile.ts',
     '  rmSync(beside, { force: true });\n',
     '',
     ['src/askKeep.test.ts']),
    ('M271-ask-prints-without-the-scrubbing', 'src/askMain.ts',
     '{ out, err, clock: Date.now,',
     '{ out: console.log, err: console.error, clock: Date.now,',
     ['src/ask.test.ts']),
    ('M272-a-key-that-an-answer-says-back-is-kept', 'src/askKeep.ts',
     "if (typeof value === 'string') return redactSecretsInJson(value);",
     "if (typeof value === 'string') return value;",
     ['src/askKeep.test.ts']),
    ('M273-a-fault-is-cut-before-a-key-is-struck-out', 'src/console.ts',
     "redactSecretsInJson(text).replace(/[^\\x20-\\x7e]+/g, ' ').slice(0, PLAIN_LINE_LENGTH);",
     "redactSecretsInJson(text.replace(/[^\\x20-\\x7e]+/g, ' ').slice(0, PLAIN_LINE_LENGTH));",
     ['src/askKeep.test.ts']),
    ('M274-a-key-that-is-written-as-escapes-is-kept', 'src/config.ts',
     'if (undone === MOST_LAYERS || redactSecrets(next) !== next) return REDACTED;',
     'if (undone === MOST_LAYERS) return REDACTED;',
     ['src/askKeep.test.ts', 'src/redaction.test.ts']),
    ('M275-a-third-call-is-made', 'src/askTries.ts',
     'export const MOST_TRIES = 2;',
     'export const MOST_TRIES = 3;',
     ['src/askTries.test.ts']),
    ('M276-a-turn-that-is-not-finished-is-an-answer', 'src/modelTurn.ts',
     'if (stop !== FINISHED) return',
     'if (false) return',
     ['src/askTries.test.ts']),
    ('M277-a-stream-that-is-cut-off-is-an-answer', 'src/modelTurn.ts',
     'const isEnded = hasEnd && isWhole;',
     'const isEnded = true;',
     ['src/askTries.test.ts']),
    ('M278-an-answer-of-a-call-that-failed-is-taken', 'src/modelTurn.ts',
     'if (status !== null && status !== HTTP_OK) return',
     'if (false) return',
     ['src/askTries.test.ts']),
    ('M279-a-refused-answer-can-search-again', 'src/ask.ts',
     'export function correctionOf({ tools: _, ...first }: ModelRequest,',
     'export function correctionOf(first: ModelRequest,',
     ['src/askTries.test.ts']),
    ('M280-a-word-is-added-to-the-first-request', 'src/askTries.ts',
     '=== null ? first : correctionOf(',
     "=== null ? correctionOf(first, '', []) : correctionOf(",
     ['src/askTries.test.ts']),
    ('M281-a-second-call-goes-out-for-a-started-game', 'src/askTries.ts',
     'if (hasStarted(start, now)) return',
     'if (false) return',
     ['src/askTries.test.ts']),
    ('M282-an-input-that-holds-a-key-is-sent', 'src/askTries.ts',
     'if (redactSecretsInJson(body) === body) return null;',
     'if (true) return null;',
     ['src/askTries.test.ts']),
    ('M283-the-key-is-in-the-request', 'src/askTries.ts',
     'const came = await call(body, key);',
     'const came = await call(JSON.stringify({ ...request, user: key }), key);',
     ['src/askTries.test.ts', 'src/askKeep.test.ts']),
    ('M463-a-count-with-a-field-named-constructor-is-not-read', 'src/modelTurn.ts',
     'const usageForm = z.looseObject({})',
     'const usageForm = z.record(z.string(), z.unknown())',
     ['src/askTries.test.ts']),
    ('M464-a-reading-that-throws-ends-the-ask', 'src/askTries.ts',
     '(kind) => turnNotRead(came, `the reading of what came failed (${kind})`)',
     '(kind) => { throw new Error(kind); }',
     ['src/askTries.test.ts']),
    ('M465-a-check-that-throws-ends-the-ask', 'src/askTries.ts',
     "(kind) => ({ turn: { ...turn, answer: null, why: `the check of the answer failed (${kind})`, noAnswer: 'not checked' }, checked: null }),",
     '(kind) => { throw new Error(kind); },',
     ['src/askTries.test.ts']),
    ('M466-a-cost-that-throws-ends-the-ask', 'src/askTries.ts',
     '(kind) => ({ cost: null, price: null, noCost: `its reckoning failed (${kind})` }),',
     '(kind) => { throw new Error(kind); },',
     ['src/askTries.test.ts']),
    ('M467-a-price-that-throws-ends-the-ask', 'src/askTries.ts',
     ('price: priceOf(turn.model, prices), noCost: null }),', '...judged, ...costs };'),
     ('price: null, noCost: null }),', '...judged, ...costs, price: priceOf(turn.model, prices) };'),
     ['src/askTries.test.ts']),
    ('M468-a-second-request-that-cannot-be-made-ends-the-ask', 'src/askTries.ts',
     "(kind) => ({ why: 'failed', words: `The making of the second request failed (${kind}).` }),",
     '(kind) => { throw new Error(kind); },',
     ['src/askTries.test.ts']),
    ('M469-a-second-call-that-throws-loses-the-first-try', 'src/askTries.ts',
     '{ ...world, call: orBrokenOff(world.call) }',
     'world',
     ['src/askTries.test.ts']),
    ('M470-the-message-of-an-error-is-in-a-reason', 'src/failedStep.ts',
     'return instead(kindOf(error));',
     'return instead(String(error));',
     ['src/askTries.test.ts']),
    ('M471-the-message-of-a-second-call-is-in-its-reason', 'src/askTries.ts',
     'broken: `it failed (${kindOf(error)})`',
     'broken: `it failed (${String(error)})`',
     ['src/askTries.test.ts']),
    ('M472-the-name-of-an-error-is-in-a-reason', 'src/failedStep.ts',
     '?.word ?? OTHER;',
     '?.word ?? (thrown as Error).name;',
     ['src/askTries.test.ts']),
    ('M473-the-name-of-an-errors-class-is-in-a-reason', 'src/failedStep.ts',
     '?.word ?? OTHER;',
     '?.word ?? (thrown as Error).constructor.name;',
     ['src/askTries.test.ts']),
    ('M474-a-try-has-a-field-more', 'src/askKeep.ts',
     ('checked, cost, price }: Try) => ({', '  faults: checked?.faults ?? null,\n'),
     ('checked, cost, price, noCost }: Try) => ({', '  faults: checked?.faults ?? null,\n  noCost,\n'),
     ['src/askTries.test.ts']),
    ('M475-a-turn-that-was-read-has-no-cost-when-its-check-throws', 'src/askTries.ts',
     'cost: costOf(turn, prices),',
     'cost: judged.turn.why === null ? costOf(turn, prices) : null,',
     ['src/askTries.test.ts']),
    ('M476-a-time-of-41-characters-is-whole', 'src/publicBoard.ts',
     'export const MOST_OF_A_TIME = 40;',
     'export const MOST_OF_A_TIME = 41;',
     ['src/ask.test.ts']),
    ('M477-a-time-of-a-number-has-no-bound', 'src/marketNumber.ts',
     '.max(MOST_OF_A_TIME, `at most ${MOST_OF_A_TIME} characters`);',
     ';',
     ['src/ask.test.ts']),
    ('M478-a-number-and-a-time-of-a-block-have-no-bound', 'src/publicBoard.ts',
     'startSchema.max(MOST_OF_A_TIME);',
     'startSchema;',
     ['src/ask.test.ts', 'src/picks.test.ts']),
    ('M479-a-hash-of-another-form-is-read', 'src/publicBoard.ts',
     'hash: z.string().regex(BLOCK_HASH)',
     'hash: z.string()',
     ['src/ask.test.ts', 'src/picks.test.ts', 'src/picksEveryGame.test.ts']),
    ('M480-a-name-that-no-row-has-runs-the-control-alone', 'tools/mutation-battery.py',
     '    if unknown:\n        sys.exit(',
     '    if False:\n        sys.exit(',
     ['src/mutationBattery.test.ts']),
    ('M481-the-names-are-looked-at-after-the-control', 'tools/mutation-battery.py',
     ('    if unknown:\n        sys.exit(', '    print(control, flush=True)\n'),
     ('    def refuse():\n        sys.exit(', '    print(control, flush=True)\n    if unknown:\n        refuse()\n'),
     ['src/mutationBattery.test.ts']),
    ('M490-a-body-is-taken-whatever-its-length', 'src/modelCall.ts',
     'if (bytes > mostBytes) return',
     'if (false) return',
     ['src/modelCall.test.ts']),
    ('M491-a-body-of-the-most-bytes-is-too-long', 'src/modelCall.ts',
     'if (bytes > mostBytes) return',
     'if (bytes >= mostBytes) return',
     ['src/modelCall.test.ts']),
    ('M492-a-call-with-a-body-that-is-too-long-is-left-open', 'src/modelCall.ts',
     '        end(why);\n        call.destroy();\n',
     '        end(why);\n',
     ['src/modelCall.test.ts']),
    ('M493-the-call-to-the-provider-has-no-most-bytes', 'src/modelCall.ts',
     'SILENCE_MS, MOST_BYTES);',
     'SILENCE_MS, Infinity);',
     ['src/modelCall.test.ts']),
    ('M494-a-thing-whose-kind-cannot-be-asked-for-ends-the-ask', 'src/failedStep.ts',
     '  } catch {\n    return OTHER;\n',
     '  } catch (error) {\n    throw error;\n',
     ['src/askTries.test.ts']),
    ('M495-a-public-record-that-cannot-be-made-ends-the-ask', 'src/askKeep.ts',
     '    return NotWritten.is(error) ? error.message : `The making of the public record failed (${kindOf(error)}).`;\n',
     '    if (NotWritten.is(error)) return error.message;\n    throw error;\n',
     ['src/askTries.test.ts']),
    ('M496-a-body-that-was-not-read-has-another-word', 'src/modelTurn.ts',
     "noAnswer: 'not read',",
     "noAnswer: 'no text',",
     ['src/askTries.test.ts']),
    ('M497-an-answer-that-was-not-checked-has-another-word', 'src/askTries.ts',
     "noAnswer: 'not checked' }",
     "noAnswer: 'no text' }",
     ['src/askTries.test.ts']),
    ('M498-a-second-request-that-failed-has-another-word', 'src/askTries.ts',
     "why: 'failed', words:",
     "why: 'started', words:",
     ['src/askTries.test.ts']),
    ('M499-a-thing-that-is-thrown-is-asked-whether-it-is-a-refusal', 'src/askKeep.ts',
     'return NotWritten.is(error) ? error.message',
     'return error instanceof NotWritten ? error.message',
     ['src/askTries.test.ts']),
    ('M500-the-check-of-a-pick-asks-a-thing-that-is-thrown', 'src/publicRecord.ts',
     'if (!NotWritten.is(error)) throw error;',
     'if (!(error instanceof NotWritten)) throw error;',
     ['src/publicRecord.test.ts']),
    ('M284-the-first-try-is-not-counted', 'src/askKeep.ts',
     'tries: tries.map(tryRecord),',
     'tries: tries.slice(-1).map(tryRecord),',
     ['src/askTries.test.ts']),
    ('M285-tokens-that-are-not-known-are-0', 'src/askKeep.ts',
     'return { used: NOT_KNOWN, usedLeftOut: 0 };',
     'return { used: 0, usedLeftOut: 0 };',
     ['src/askTries.test.ts']),
    ('M286-a-cost-that-is-not-known-is-0', 'src/askKeep.ts',
     '(cost === null ? NOT_KNOWN : dollarsOf(cost));',
     'dollarsOf(cost ?? 0);',
     ['src/askTries.test.ts', 'src/modelCost.test.ts']),
    ('M287-a-body-is-kept-beside-what-was-read-of-it', 'src/askKeep.ts',
     'came: turn.read,',
     'came: { ...turn.read, body: came.body },',
     ['src/askKeep.test.ts']),
    ('M288-the-key-goes-to-another-host', 'src/modelCall.ts',
     "host: 'api.anthropic.com'",
     "host: 'api.example.com'",
     ['src/modelCall.test.ts']),
    ('M289-a-call-that-is-alive-is-ended', 'src/modelCall.ts',
     '          silence.refresh();\n          parts.push(part);',
     '          parts.push(part);',
     ['src/modelCall.test.ts']),
    ('M290-two-asks-at-once-are-both-made', 'src/askLock.ts',
     "if (typeof held === 'string') throw",
     'if (false) throw',
     ['src/askLock.test.ts']),
    ('M291-a-stopped-ask-is-not-told-of', 'src/askLock.ts',
     'keepTimes([...stoppedBefore, new Date(clock()).toISOString()]);',
     'keepTimes(stoppedBefore);',
     ['src/askLock.test.ts']),
    ('M292-a-call-is-made-that-cannot-be-kept', 'src/askLock.ts',
     '  for (const each of [folder, publicFolder(folder), recordsFolder(folder), locks]) tryFolder(home, each);\n',
     '  tryFolder(home, locks);\n',
     ['src/askKeep.test.ts']),
    ('M293-the-form-has-a-limit-that-is-refused', 'src/modelAnswer.ts',
     "'multipleOf', 'maxItems'] as const;",
     "'maxItems'] as const;",
     ['src/askKeep.test.ts']),
    ('M294-a-key-that-is-written-as-a-number-is-kept', 'src/askKeep.ts',
     'Object.keys(value ?? {}) : [String(value)];',
     'Object.keys(value ?? {}) : [];',
     ['src/askKeep.test.ts']),
    ('M295-a-key-that-is-the-name-of-a-field-is-kept', 'src/askKeep.ts',
     'Object.keys(value ?? {}) : [String(value)];',
     '[] : [String(value)];',
     ['src/askKeep.test.ts']),
    ('M296-a-count-with-a-price-of-its-own-is-left-out-of-the-cost', 'src/modelCost.ts',
     'const NONE = z.literal(0).nullish();',
     'const NONE = z.unknown();',
     ['src/modelCost.test.ts']),
    ('M297-a-turn-with-nothing-out-has-a-cost', 'src/modelCost.ts',
     'output_tokens: z.int().positive(),',
     'output_tokens: z.int().min(0),',
     ['src/modelCost.test.ts']),
    ('M298-the-first-try-is-left-out-of-the-cost', 'src/askKeep.ts',
     'sumOf(tries.map(',
     'sumOf(tries.slice(-1).map(',
     ['src/modelCost.test.ts']),
    ('M299-searches-that-are-not-counted-cost-nothing', 'src/modelCost.ts',
     'return usage !== null && searches.length === 0 ? 0 : null;',
     'return 0;',
     ['src/modelCost.test.ts', 'src/publicRecord.test.ts']),
    ('M300-a-model-with-no-price-gets-the-price-of-another', 'src/modelCost.ts',
     '(prices[model] ?? null) : null);',
     '(prices[model] ?? null) : (Object.values(prices)[0] ?? null));',
     ['src/modelCost.test.ts']),
    ('M348-the-pieces-of-a-block-are-kept-one-by-one', 'src/modelTurn.ts',
     'stream.blocks.set(event.index, { ...block, text: `${block.text}${pieceOf(event.delta)}` });',
     'stream.blocks.set(event.index + stream.blocks.size, { ...block, text: pieceOf(event.delta) });',
     ['src/askKeep.test.ts']),
    ('M349-what-an-event-says-that-is-passed-over-is-kept', 'src/modelTurn.ts',
     'const type = namedType(typeOf(data));',
     "const type = JSON.stringify(data) ?? '';",
     ['src/askKeep.test.ts']),
    ('M350-a-type-that-the-reference-does-not-name-is-kept', 'src/modelTurn.ts',
     'NAMED_TYPES.has(type) ? type',
     '/^[a-z0-9_]{1,64}$/.test(type) ? type',
     ['src/askKeep.test.ts']),
    ('M351-a-stream-with-lines-that-end-in-cr-is-not-read', 'src/modelTurn.ts',
     'const LINE_END = /\\r\\n|\\n|\\r/;',
     'const LINE_END = /\\r?\\n/;',
     ['src/askKeep.test.ts', 'src/askTries.test.ts']),
    ('M352-a-count-that-cannot-be-written-is-read', 'src/modelTurn.ts',
     '.refine((usage) => isNestedWithin(MOST_NESTED, usage));',
     ';',
     ['src/askKeep.test.ts']),
    ('M301-no-driver-with-a-rating-above-1-passes', 'src/modelAnswer.ts',
     '(pick.driver === NO_DRIVER) === RATINGS.every(',
     'pick.driver === NO_DRIVER || !RATINGS.every(',
     ['src/askKeep.test.ts']),
    ('M302-a-driver-with-every-rating-at-1-passes', 'src/modelAnswer.ts',
     '(pick.driver === NO_DRIVER) === RATINGS.every(',
     'pick.driver !== NO_DRIVER || RATINGS.every(',
     ['src/askKeep.test.ts']),
    ('M303-the-drivers-fault-is-not-named-beside-another', 'src/modelAnswer.ts',
     '  when: ({ value }: { value: unknown }) => isObject(value),\n',
     '',
     ['src/askKeep.test.ts']),
    ('M304-a-seventh-player-passes', 'src/modelAnswer.ts',
     'z.array(z.unknown()).max(MOST_PLAYERS, { abort: true })',
     'z.array(z.unknown())',
     ['src/askKeep.test.ts']),
    ('M305-a-player-with-no-name-passes', 'src/modelAnswer.ts',
     'name: nameForm, plays',
     'name: z.string(), plays',
     ['src/askKeep.test.ts']),
    ('M306-a-player-of-neither-side-passes', 'src/modelAnswer.ts',
     'team: z.enum(TEAMS)',
     'team: z.string()',
     ['src/askKeep.test.ts']),
    ('M307-a-note-of-no-words-passes', 'src/modelAnswer.ts',
     'note: wordsForm(NOTE_WORDS, NOTE_LENGTH)',
     "note: wordsForm(NOTE_WORDS, NOTE_LENGTH).or(z.string().refine((text) => text.trim() === ''))",
     ['src/askKeep.test.ts']),
    ('M308-a-note-of-16-words-passes', 'src/modelAnswer.ts',
     'note: wordsForm(NOTE_WORDS, NOTE_LENGTH)',
     'note: wordsForm(NOTE_WORDS + 1, NOTE_LENGTH)',
     ['src/askKeep.test.ts']),
    ('M309-a-field-more-of-the-facts-is-dropped-and-not-named', 'src/modelAnswer.ts',
     '  return z.strictObject({\n    players',
     '  return z.object({\n    players',
     ['src/askKeep.test.ts']),
    ('M310-a-pick-with-no-driver-is-not-kept', 'src/askKeep.ts',
     'if (createFile(file, textOf(answer))) kept',
     "if (answer['driver'] === 'none') continue;\n    if (createFile(file, textOf(answer))) kept",
     ['src/askKeep.test.ts']),
    ('M321-our-own-book-is-sent', 'src/gameInput.ts',
     '    notebook: { version: NOT_GIVEN },\n',
     '    notebook: { version: NOT_GIVEN },\n'
     '    ours: game.markets,\n',
     ['src/ask.test.ts']),
    ('M322-a-market-that-our-book-does-not-offer-is-not-asked', 'src/askMain.ts',
     ('import type { BoardGame }',
      'const number = marketNumber(game, market);'),
     ('import { offerOf, type BoardGame }',
      "const number = offerOf(game, market).offered ? marketNumber(game, market) : 'our book does not offer it';"),
     ['src/ask.test.ts']),
    ('M323-a-price-within-100-is-whole', 'src/marketNumber.ts',
     'refine(isAmericanPrice,',
     'refine(Number.isInteger,',
     ['src/ask.test.ts']),
    ('M324-a-price-is-made-up-for-one-that-is-missing', 'src/marketNumber.ts',
     "z.number().safe().refine(isAmericanPrice, 'it is not an American price')",
     'z.number().safe().nullable().transform((price) => price ?? -110)',
     ['src/ask.test.ts']),
    ('M325-two-lines-that-do-not-mirror-are-whole', 'src/marketNumber.ts',
     'awayLine + homeLine === 0',
     'true',
     ['src/ask.test.ts']),
    ('M326-a-line-between-two-tenths-is-whole', 'src/marketNumber.ts',
     'ticksOf(line) / TICKS_PER_POINT === line',
     'true',
     ['src/ask.test.ts']),
    ('M327-a-time-in-utc-is-sent', 'src/gameInput.ts',
     'now: easternTime(read)',
     'now: new Date(read).toISOString()',
     ['src/ask.test.ts']),
    ('M328-the-time-left-is-by-this-machines-clock', 'src/gameInput.ts',
     'durationOf(start - read)',
     'durationOf(start - now)',
     ['src/ask.test.ts']),
    ('M329-a-length-of-time-is-rounded-up', 'src/gameInput.ts',
     'Math.floor(ms / MS_PER_MINUTE)',
     'Math.ceil(ms / MS_PER_MINUTE)',
     ['src/ask.test.ts']),
    ('M330-a-change-after-the-read-is-counted-back', 'src/gameInput.ts',
     'if (minutes < 1) return',
     'if (minutes === 0) return',
     ['src/ask.test.ts']),
    ('M331-the-clocks-never-change', 'src/slateDate.ts',
     "  timeZone: 'America/New_York',\n"
     "  weekday: 'long',",
     "  timeZone: 'Etc/GMT+5',\n"
     "  weekday: 'long',",
     ['src/ask.test.ts']),
    ('M332-a-game-that-had-started-at-the-read-is-asked', 'src/plannedGame.ts',
     'hasStarted(startsAt, Math.max(now, readAt))',
     'hasStarted(startsAt, now)',
     ['src/ask.test.ts']),
    ('M333-each-chance-is-rounded-on-its-own', 'src/odds.ts',
     '(PLACES - thousandths) / PLACES',
     'Number((BigInt(PLACES) * (whole - part) + whole / HALVES_IN_ONE) / whole) / PLACES',
     ['src/ask.test.ts']),
    ('M334-the-margin-is-left-in-the-chances', 'src/odds.ts',
     'return { part: returns + lead, whole: HALVES_IN_ONE * returns };',
     'return { part: staked(first) * returned(second), whole: returns };',
     ['src/clv.test.ts', 'src/ask.test.ts']),
    ('M335-each-chance-stands-beside-the-other-price', 'src/gameInput.ts',
     'fairChances(first.price, second.price)',
     'fairChances(second.price, first.price)',
     ['src/ask.test.ts']),
    ('M336-a-new-kept-answer-says-that-it-is-of-the-first-version', 'src/keptAnswerForm.ts',
     "KEPT_ANSWER_V2 = 'kept-answer-v2'",
     "KEPT_ANSWER_V2 = 'kept-answer-v1'",
     ['src/askKeep.test.ts']),
    ('M337-a-pick-is-recorded-at-the-other-sides-price', 'src/publicRecord.ts',
     '(on.price as Record<string, number>)[side]',
     'Object.entries(on.price).find(([name]) => name !== side)?.[1]',
     ['src/askKeep.test.ts']),
    ('M338-a-word-of-a-prompt-is-changed', 'prompts/full-draft-2.txt',
     'when/if this line movement',
     'when and if this line movement',
     ['src/ask.test.ts']),
    ('M339-a-draft-ends-in-another-line', 'prompts/plain-draft-2.txt',
     'reasons: 1 to 80 words.\n',
     'reasons: 1 to 80 words.\n\n',
     ['src/ask.test.ts']),
    ('M340-a-text-one-character-too-long-passes', 'src/modelAnswer.ts',
     'z.string().max(most, `at most',
     'z.string().max(most + 1, `at most',
     ['src/askKeep.test.ts']),
    ('M341-a-text-at-its-most-characters-is-refused', 'src/modelAnswer.ts',
     'z.string().max(most, `at most',
     'z.string().max(most - 1, `at most',
     ['src/askKeep.test.ts']),
    ('M342-a-mark-that-turns-the-reading-direction-passes', 'src/hiddenCharacters.ts',
     '  [0x202a, 0x202e],\n',
     '',
     ['src/askKeep.test.ts']),
    ('M343-a-control-character-passes', 'src/hiddenCharacters.ts',
     '  [0x0000, 0x001f],\n',
     '',
     ['src/askKeep.test.ts']),
    ('M344-a-separator-of-lines-passes', 'src/hiddenCharacters.ts',
     '  [0x2028, 0x2029],\n',
     '',
     ['src/askKeep.test.ts']),
    ('M345-letters-beyond-ascii-are-refused', 'src/modelAnswer.ts',
     '(text) => hiddenIn(text) === null,',
     '(text) => /^[ -~]*$/.test(text),',
     ['src/askKeep.test.ts']),
    ('M346-each-entry-of-a-list-that-is-too-long-is-a-fault', 'src/modelAnswer.ts',
     'z.array(z.unknown()).max(MOST_PLAYERS, { abort: true }).pipe(z.array(playerForm))',
     'z.array(playerForm).max(MOST_PLAYERS)',
     ['src/askKeep.test.ts']),
    ('M347-a-total-that-is-not-above-0-is-whole', 'src/marketNumber.ts',
     "lineForm.refine((line) => line > 0, 'a total is above 0')",
     'lineForm',
     ['src/ask.test.ts']),
    ('M353-a-chance-is-worked-in-numbers-that-are-not-exact', 'src/odds.ts',
     'Number((BigInt(PLACES) * part + whole / HALVES_IN_ONE) / whole)',
     'Math.round((PLACES * Number(part)) / Number(whole))',
     ['src/ask.test.ts']),
    ('M371-the-margin-comes-off-in-proportion', 'src/odds.ts',
     'return { part: returns + lead, whole: HALVES_IN_ONE * returns };',
     'return { part: staked(first) * returned(second), whole: staked(first) * returned(second) + staked(second) * returned(first) };',
     ['src/clv.test.ts', 'src/ask.test.ts']),
    ('M372-any-decimal-is-read-as-an-american-price', 'src/odds.ts',
     ' && americanToDecimal(price) === decimal',
     '',
     ['src/clv.test.ts']),
    ('M373-a-blend-is-graded-in-proportion', 'src/devig.ts',
     'twoWay: halfMarginTwoWay',
     'twoWay: proportionalTwoWay',
     ['src/clv.test.ts', 'src/ladder.test.ts']),
    ('M374-a-blend-is-named-by-the-one-feeds-method', 'src/devig.ts',
     '{ name: HALF_MARGIN_DEVIG_METHOD',
     '{ name: PROPORTIONAL_DEVIG_METHOD',
     ['src/clv.test.ts']),
    ('M375-any-stored-chance-of-a-blend-passes', 'src/devig.ts',
     'storedWithin: 0.00125',
     'storedWithin: 1',
     ['src/clv.test.ts']),
    ('M376-a-blend-whose-prices-were-rounded-is-refused', 'src/devig.ts',
     'storedWithin: 0.00125',
     'storedWithin: 1e-9',
     ['src/clv.test.ts']),
    ('M377-one-feeds-close-is-held-only-as-a-blend-is', 'src/devig.ts',
     'storedWithin: 1e-9',
     'storedWithin: 0.00125',
     ['src/clv.test.ts']),
    ('M378-a-blend-is-graded-from-its-stored-chance', 'src/clv.ts',
     'if (source !== BLEND_CLOSE_SOURCE) return { away, home };',
     'if (source !== null) return { away, home };',
     ['src/clv.test.ts']),
    ('M379-a-blend-without-prices-passes', 'src/clv.ts',
     'if (awayDecimal === null) return close.source === BLEND_CLOSE_SOURCE;',
     'if (awayDecimal === null) return false;',
     ['src/clv.test.ts']),
    ('M380-an-entry-against-a-blend-goes-by-the-one-feeds-method', 'src/clv.ts',
     'devig.twoWay(entryDecimal, entryOppositeDecimal)',
     'devigFor(CLOSE_SOURCE).twoWay(entryDecimal, entryOppositeDecimal)',
     ['src/clv.test.ts']),
    ('M381-a-shin-recompute-stands-beside-a-blend', 'src/clv.ts',
     'close.source === BLEND_CLOSE_SOURCE ? null : ({',
     '({',
     ['src/clv.test.ts']),
    ('M382-the-ladders-entry-goes-by-the-one-feeds-method', 'src/ladder.ts',
     ("import { devigFor } from './devig.js';", 'devigFor(close.source).twoWay('),
     ("import { proportionalTwoWay } from './devig.js';", 'proportionalTwoWay('),
     ['src/ladder.test.ts']),
    ('M383-the-ladder-reads-a-blends-stored-chance', 'src/ladder.ts',
     'solveCloseImpliedMean(close.line, closing.away, params.k)',
     'solveCloseImpliedMean(close.line, close.awayPNovig ?? 0, params.k)',
     ['src/ladder.test.ts']),
    ('M384-the-scorer-asks-for-the-one-feed-alone', 'src/fetchers.ts',
     "source=in.(${SCORED_CLOSE_SOURCES.join(',')})",
     'source=eq.${CLOSE_SOURCE}',
     ['src/fetchers.test.ts']),
    ('M385-the-scorer-refuses-a-blend-that-came', 'src/fetchers.ts',
     "network, SCORED_CLOSE_SOURCES, 'fetchClosingLines')",
     "network, [CLOSE_SOURCE], 'fetchClosingLines')",
     ['src/fetchers.test.ts']),
    ('M386-the-audit-takes-a-blend', 'src/fetchers.ts',
     "network, [CLOSE_SOURCE], 'fetchClosingLinesByMarket')",
     "network, SCORED_CLOSE_SOURCES, 'fetchClosingLinesByMarket')",
     ['src/fetchers.test.ts']),
    ('M387-a-close-of-any-source-is-graded', 'src/scoring.ts',
     'if (!isScoredCloseSource(row.source)) {',
     'if (!isScoredCloseSource(row.source) && row.source === null) {',
     ['src/scoring.test.ts']),
    ('M388-a-record-names-one-method-for-every-pick', 'src/scoring.ts',
     'devigMethod: pick.result.devigMethod',
     'devigMethod: DEVIG_METHODS.primary',
     ['src/scoring.test.ts']),
    ('M389-a-record-does-not-name-its-closes-source', 'src/scoring.ts',
     '              source: pick.close.source,\n',
     '',
     ['src/scoring.test.ts']),
    ('M390-a-run-counts-every-close-under-each-source', 'src/scoring.ts',
     'scored.filter((p) => p.close?.source === source).length]',
     'scored.filter((p) => p.close !== null).length]',
     ['src/scoring.test.ts']),
    ('M391-the-scorecard-counts-the-other-sources-closes', 'src/scorecard.ts',
     'scored.filter((p) => p.close?.source === source).length',
     'scored.filter((p) => p.close !== null && p.close.source !== source).length',
     ['src/scoring.test.ts']),
    ('M392-the-input-keeps-its-old-version', 'src/gameInput.ts',
     "GAME_INPUT_VERSION = 'game-input-v3'",
     "GAME_INPUT_VERSION = 'game-input-v2'",
     ['src/askKeep.test.ts']),
    ('M354-a-time-that-cannot-be-read-is-whole', 'src/marketNumber.ts',
     ".refine(Number.isFinite, 'it is no time that can be read')",
     '',
     ['src/ask.test.ts']),
    ('M355-a-record-has-no-age-of-a-number', 'src/askKeep.ts',
     '[market, number.asWritten]',
     '[market, { ...number.asWritten, pollCapturedAt: number.asWritten.changedAt }]',
     ['src/askKeep.test.ts']),
    ('M356-a-number-with-no-fetch-time-is-whole', 'src/marketNumber.ts',
     ('pollCapturedAt: instantForm }', 'pollCapturedAt: z.string() }'),
     ('pollCapturedAt: instantForm.catch(0) }', "pollCapturedAt: z.string().catch('') }"),
     ['src/ask.test.ts']),
    ('M357-an-old-number-is-refused', 'src/gameInput.ts',
     '  if (!teams.success) throw',
     "  if (asked.some(({ number }) => read - number.changedAt > HOURS_PER_DAY * MINUTES_PER_HOUR * MS_PER_MINUTE)) throw new NotAsked('old');\n"
     '  if (!teams.success) throw',
     ['src/askKeep.test.ts']),
    ('M358-a-teams-name-of-any-form-is-sent', 'src/gameInput.ts',
     'nameForm.safeParse(name).error?.issues ?? []',
     "name === '' ? [{ message: 'a name is not empty' }] : []",
     ['src/ask.test.ts']),
    ('M359-a-teams-name-is-in-its-refusal', 'src/gameInput.ts',
     "context.addIssue({ code: 'custom', message })",
     "context.addIssue({ code: 'custom', message: `${message}: ${name}` })",
     ['src/ask.test.ts']),
    ('M360-a-fetch-time-is-sent', 'src/gameInput.ts',
     ('changedAt } = number;',
      '    lastMoved: `${durationOf(read - changedAt)} ago`,\n'),
     ('changedAt, asWritten } = number;',
      '    lastMoved: `${durationOf(read - changedAt)} ago`,\n'
      '    lastFetched: asWritten.pollCapturedAt,\n'),
     ['src/ask.test.ts']),
    ('M311-a-dearer-region-costs-the-published-price', 'src/modelCost.ts',
     "inference_geo: z.literal('global'),",
     'inference_geo: z.string(),',
     ['src/modelCost.test.ts']),
    ('M312-what-a-search-found-is-not-kept', 'src/askKeep.ts',
     'searches: turn.searches,',
     'searches: [],',
     ['src/modelCost.test.ts']),
    ('M313-a-search-that-failed-is-not-told-of', 'src/modelTurn.ts',
     'failed: data?.error_code ?? NO_RESULT',
     'failed: null',
     ['src/modelCost.test.ts']),
    ('M361-a-type-that-the-reference-names-is-not-kept', 'src/modelTurn.ts',
     "  'container_upload',\n",
     '',
     ['src/askKeep.test.ts']),
    ('M362-a-text-of-any-kind-in-the-count-is-kept', 'src/askKeep.ts',
     "(typeof value === 'string' && PLAIN_WORD.test(value))",
     "typeof value === 'string'",
     ['src/askKeep.test.ts']),
    ('M363-a-number-of-any-kind-in-the-count-is-kept', 'src/askKeep.ts',
     'Number.isSafeInteger(value)',
     "typeof value === 'number'",
     ['src/askKeep.test.ts']),
    ('M364-a-field-of-the-count-is-kept-whatever-its-name', 'src/askKeep.ts',
     '(PLAIN_WORD.test(name) ? kept(value)',
     '(true ? kept(value)',
     ['src/askKeep.test.ts']),
    ('M365-what-is-left-out-of-the-count-is-not-told-of', 'src/askKeep.ts',
     'usedLeftOut += 1;',
     'usedLeftOut += 0;',
     ['src/askKeep.test.ts']),
    ('M366-a-cost-is-of-the-plain-words-of-the-count-alone', 'src/askTries.ts',
     'cost: costOf(turn, prices),',
     'cost: costOf({ ...turn, usage: JSON.parse(JSON.stringify(turn.usage), (_, value) => '
     "(typeof value === 'string' && !/^[a-z0-9_]{1,64}$/.test(value) ? undefined : value)) }, prices),",
     ['src/modelCost.test.ts']),
    ('M367-a-null-of-the-count-is-left-out', 'src/askKeep.ts',
     "value === null || typeof value === 'boolean' ||",
     "typeof value === 'boolean' ||",
     ['src/askKeep.test.ts']),

    # --- the entries: their texts, their files, whose they are, and the bet switch
    ('M401-the-form-is-not-asked', 'src/entry.ts',
     'if (!read.success) throw',
     'if (false) throw',
     ['src/entry.test.ts']),
    ('M402-a-hidden-character-passes', 'src/entryForm.ts',
     'hiddenIn(words) === null',
     'true',
     ['src/entry.test.ts']),
    ('M403-a-line-end-after-the-last-byte', 'src/entry.ts',
     'createFile(entryPath(home, pick), text, () => {',
     'createFile(entryPath(home, pick), `${text}\\n`, () => {',
     ['src/entry.test.ts']),
    ('M404-the-home-teams-line-under-both', 'src/marketNumber.ts',
     '{ away: -line, home: line }',
     '{ away: line, home: line }',
     ['src/entry.test.ts']),
    ('M405-a-time-that-is-rounded-up', 'src/entry.ts',
     'Math.floor(ms / MS_PER_SECOND)',
     'Math.ceil(ms / MS_PER_SECOND)',
     ['src/entry.test.ts']),
    ('M406-the-two-times-change-places', 'src/entry.ts',
     'taken: secondsOf(number.pollCapturedAt), time: secondsOf(readAt)',
     'taken: secondsOf(readAt), time: secondsOf(number.pollCapturedAt)',
     ['src/entry.test.ts']),
    ('M407-the-last-change-in-the-place-of-the-last-take', 'src/marketNumber.ts',
     '=> ({ changedAt, pollCapturedAt });',
     '=> ({ changedAt, pollCapturedAt: changedAt });',
     ['src/ruleEntries.test.ts']),
    ('M408-a-key-passes', 'src/entry.ts',
     'if (redactSecretsInJson(text) !== text) throw',
     'if (false) throw',
     ['src/entry.test.ts']),
    ('M409-a-file-is-written-over', 'src/entry.ts',
     ("import { existsSync } from 'node:fs';",
      "import { createFile } from './durableFile.js';",
      'createFile(entryPath(home, pick), text, () => {'),
     ("import { existsSync, mkdirSync } from 'node:fs';",
      "import { replaceFile } from './durableFile.js';",
      '((last: () => void) => (last(), mkdirSync(answersFolder(home), { recursive: true }), replaceFile(entryPath(home, pick), text), true))(() => {'),
     ['src/entry.test.ts']),
    ('M410-a-second-entry-is-not-seen-first', 'src/writeEntryMain.ts',
     'if (hasEntry(home, pick)) throw',
     'if (false) throw',
     ['src/writeEntry.test.ts']),
    ('M411-the-word-is-given-for-a-file-that-was-not-written', 'src/writeEntryMain.ts',
     'if (!keepEntry(home, pick, last.text, last.read.planned.startsAt, world.clock)) throw',
     'if (!keepEntry(home, pick, last.text, last.read.planned.startsAt, world.clock) && false) throw',
     ['src/writeEntry.test.ts']),
    ('M412-the-clock-is-not-asked', 'src/plannedGame.ts',
     'Math.max(now, readAt)',
     'readAt',
     ['src/ruleEntries.test.ts']),
    ('M413-the-reads-time-is-not-asked', 'src/plannedGame.ts',
     'Math.max(now, readAt)',
     'now',
     ['src/ruleEntries.test.ts']),
    ('M414-at-its-start-a-game-has-not-started', 'src/plannedGame.ts',
     'start <= now',
     'start < now',
     ['src/ruleEntries.test.ts']),
    ('M415-a-row-that-has-ended-counts', 'src/entrants.ts',
     'row.first <= block && block <= endOf(row)',
     'row.first <= block',
     ['src/ruleEntries.test.ts']),
    ('M416-a-row-that-has-not-begun-counts', 'src/entrants.ts',
     'row.first <= block && block <= endOf(row)',
     'block <= endOf(row)',
     ['src/ruleEntries.test.ts']),
    ('M417-the-first-row-in-the-place-of-its-own', 'src/ruleEntries.ts',
     'counting.find((each) => each.entrant === entrant)',
     'counting[0]',
     ['src/ruleEntries.test.ts']),
    ('M418-a-rule-is-taken-for-a-person', 'src/writeEntryMain.ts',
     '.filter(isPerson)',
     '',
     ['src/writeEntry.test.ts']),
    ('M419-the-first-of-two-people', 'src/writeEntryMain.ts',
     'if (others.length > 0) throw',
     'if (false) throw',
     ['src/writeEntry.test.ts']),
    ('M420-two-rows-at-one-block', 'src/entrants.ts',
     'one.first <= endOf(other) && other.first <= endOf(one)',
     'false',
     ['src/entrants.test.ts']),
    ('M421-the-switch-is-on-without-its-word', 'src/picksMain.ts',
     'const bet = read.bet === true;',
     'const bet = true;',
     ['src/ruleEntries.test.ts']),
    ('M422-a-pass-that-writes-entries-goes-on-to-bet', 'src/picksMain.ts',
     '      await writeEntries(games, world);\n'
      '      return DONE;',
     '      await writeEntries(games, world);',
     ['src/ruleEntries.test.ts']),
    ('M423-the-timer-names-the-switch', 'operations/picks.service',
     'picks --every-open-game',
     'picks --bet --every-open-game',
     ['src/ruleEntries.test.ts']),
    ('M424-the-favorite-by-the-other-teams-price', 'src/ruleEntries.ts',
     'homeDecimal: americanToDecimal(home.price), awayDecimal: americanToDecimal(away.price)',
     'homeDecimal: americanToDecimal(away.price), awayDecimal: americanToDecimal(home.price)',
     ['src/ruleEntries.test.ts']),
    ('M425-one-market-holds-back-the-other', 'src/ruleEntries.ts',
     '      to.fails(what, number);\n'
      '      continue;',
     '      return to.fails(what, number);',
     ['src/ruleEntries.test.ts']),
    ('M426-the-read-of-the-last-screen-is-kept', 'src/writeEntryMain.ts',
     'keepEntry(home, pick, last.text, ',
     'keepEntry(home, pick, shown.text, ',
     ['src/writeEntry.test.ts']),
    ('M427-a-number-that-moved-is-kept', 'src/writeEntryMain.ts',
     'if (numberOf(last) === numberOf(shown)) {',
     'if (numberOf(last) !== undefined) {',
     ['src/writeEntry.test.ts']),
    ('M428-any-word-keeps-it', 'src/writeEntryMain.ts',
     ')) !== KEEP) throw',
     ')) === null) throw',
     ['src/writeEntry.test.ts']),
    ('M429-a-word-with-a-space-keeps-it', 'src/writeEntryMain.ts',
     'if ((await askLine(world, `Type "${KEEP}" to keep it. Anything else leaves nothing behind: `)) !== KEEP)',
     'if ((await askLine(world, `Type "${KEEP}" to keep it. Anything else leaves nothing behind: `)).trim() !== KEEP)',
     ['src/writeEntry.test.ts']),
    ('M430-words-with-a-key-get-as-far-as-the-entry', 'src/writeEntryMain.ts',
     'if (redactSecretsInJson(words) !== words) throw',
     'if (false) throw',
     ['src/writeEntry.test.ts']),
    ('M431-a-sides-price-of-the-other-side', 'src/entryScreen.ts',
     'first.side === side ? first : second',
     'first.side === side ? second : first',
     ['src/writeEntry.test.ts']),
    ('M432-a-finished-game-is-read-again', 'src/picksMain.ts',
     'if (allWritten(home, BASELINE_RULES_PARTICIPANTS, game)) return;',
     '',
     ['src/ruleEntries.test.ts']),
    ('M459-an-entry-gets-its-name-after-the-start', 'src/entry.ts',
     '    if (hasStarted(startsAt, clock())) throw new NotWritten(startedWords(pick.game));\n',
     '',
     ['src/ruleEntries.test.ts', 'src/writeEntry.test.ts']),
    ('M460-the-start-is-looked-at-before-the-file-is-whole', 'src/durableFile.ts',
     ('    beforeItsName();\n', '  rmSync(beside, { force: true });\n  writeFlushed(beside, text);\n'),
     ('', '  rmSync(beside, { force: true });\n  beforeItsName();\n  writeFlushed(beside, text);\n'),
     ['src/ruleEntries.test.ts']),
    ('M461-an-entry-is-kept-under-another-persons-row', 'src/writeEntryMain.ts',
     'now.person.entrant !== pick.entrant',
     'false',
     ['src/writeEntry.test.ts']),
    ('M433-a-game-whose-number-names-a-path-is-visited', 'src/picksMain.ts',
     'if (!canBeNamed({ game: game.gameId, entrants: BASELINE_RULES_PARTICIPANTS })) throw',
     'if (false) throw',
     ['src/ruleEntries.test.ts']),
    # --- the entry of a model, and the public record that it is made from ---------
    ('M434-an-entry-names-another-hash', 'src/publicRecord.ts',
     'record: sha256 },',
     'record: prompt.sha256 },',
     ['src/publicRecord.test.ts']),
    ('M435-an-entry-has-another-time-than-its-record', 'src/publicRecord.ts',
     'read: { block: read.block, taken, time: read.time },',
     'read: { block: read.block, taken: read.time, time: read.time },',
     ['src/publicRecord.test.ts']),
    ('M436-a-public-fault-names-an-unknown-field', 'src/modelAnswer.ts',
     'message: quotes === true ? UNKNOWN_FIELD : message',
     'message',
     ['src/publicRecord.test.ts']),
    ('M437-a-public-record-holds-a-key', 'src/publicRecord.ts',
     'if (redactSecretsInJson(text) !== text) throw',
     'if (false) throw',
     ['src/publicRecord.test.ts']),
    ('M438-a-public-record-of-other-bytes-is-used', 'src/publicRecord.ts',
     'name === publicName(entrant, game, sha256Hex(bytes)) ?',
     "name !== '' ?",
     ['src/publicRecord.test.ts']),
    ('M439-a-public-record-written-another-way-is-read', 'src/publicRecord.ts',
     'if (canonicalize(record) !== text) throw',
     'if (false) throw',
     ['src/publicRecord.test.ts']),
    ('M440-a-stopped-ask-is-paid-for-twice', 'src/askMain.ts',
     'if (home !== null && !isShown) mend(',
     'if (false) mend(',
     ['src/askKeep.test.ts']),
    ('M441-a-show-writes-what-a-stopped-ask-left-out', 'src/askMain.ts',
     'if (home !== null && !isShown) mend(',
     'if (home !== null) mend(',
     ['src/askKeep.test.ts']),
    ('M442-a-trial-is-kept-as-an-ask', 'src/askKeep.ts',
     'ask.trial ? keepTrial(',
     'false ? keepTrial(',
     ['src/publicRecord.test.ts']),
    ('M443-an-entry-is-written-after-the-start', 'src/askKeep.ts',
     'keepEntry(home, pick, text, start, clock)',
     'keepEntry(home, pick, text, start, () => 0)',
     ['src/publicRecord.test.ts']),
    ('M462-an-entry-that-was-written-is-not-told-of', 'src/askKeep.ts',
     'return { entries, noEntry: error.message };',
     'return { entries: [], noEntry: error.message };',
     ['src/publicRecord.test.ts']),
    ('M444-an-entrant-whose-row-does-not-count-is-asked', 'src/askMain.ts',
     'rowsAt(rows, block).find(',
     'rows.find(',
     ['src/publicRecord.test.ts']),
    ('M445-an-entry-that-is-too-long-is-found-too-late', 'src/askTries.ts',
     'misfits.length === 0 ? checked',
     'true ? checked',
     ['src/publicRecord.test.ts']),
    ('M446-a-chance-of-five-places-passes-the-check', 'src/modelAnswer.ts',
     ".refine(fitsDecimals, 'at most four decimal places')",
     '',
     ['src/publicRecord.test.ts']),
    ('M447-what-is-hidden-passes-the-check', 'src/modelAnswer.ts',
     '(text) => hiddenIn(text) === null,',
     '() => true,',
     ['src/publicRecord.test.ts']),
    ('M448-a-public-record-comes-after-the-asks-own', 'src/askKeep.ts',
     ('    keepPublic(folder, ask.entrant.entrant, ask.game, open);\n', 'keepRecord(recordsFolder(folder), ask, told, open);\n'),
     ('', "keepRecord(recordsFolder(folder), ask, told, open);\n  if (typeof open !== 'string') keepPublic(publicFolder(folder), entrant, game, open);\n"),
     ['src/askKeep.test.ts']),
    ('M449-a-game-that-no-entry-can-hold-is-asked', 'src/askMain.ts',
     'return misfit === null ? number',
     'return true ? number',
     ['src/ask.test.ts']),
    ('M450-a-call-is-made-whose-public-record-cannot-be-kept', 'src/askLock.ts',
     '[folder, publicFolder(folder), recordsFolder',
     '[folder, recordsFolder',
     ['src/askKeep.test.ts']),
    ('M451-tokens-that-are-not-known-are-none', 'src/publicRecord.ts',
     'input_tokens: countForm.nullable().catch(null),\n  output',
     'input_tokens: countForm.nullable().catch(0),\n  output',
     ['src/publicRecord.test.ts']),
    ('M452-a-cost-that-is-not-known-is-none', 'src/publicRecord.ts',
     'cost: { usd: usd === null ? null : dollarsOf(usd) }',
     'cost: { usd: dollarsOf(usd ?? 0) }',
     ['src/publicRecord.test.ts']),
    ('M453-the-word-for-another-model-could-be-its-name', 'src/publicRecord.ts',
     "OTHER_MODEL = 'another model'",
     "OTHER_MODEL = 'other'",
     ['src/publicRecord.test.ts']),
    ('M454-a-models-entry-has-goalies-in-any-league', 'src/modelEntryForm.ts',
     '(game.league === HOCKEY) === (goalies !== undefined)',
     'game.league !== HOCKEY || goalies !== undefined',
     ['src/publicRecord.test.ts']),
    ('M455-a-models-entry-has-a-driver-with-nothing-to-drive', 'src/modelEntryForm.ts',
     '.refine(driverFits, {',
     '.refine(() => true, {',
     ['src/publicRecord.test.ts']),
    ('M456-a-public-record-has-another-line-end', 'src/publicRecord.ts',
     '  const text = canonicalize(record);\n',
     '  const text = `${canonicalize(record)}\\n`;\n',
     ['src/publicRecord.test.ts']),
    ('M457-an-ask-with-no-entry-says-that-it-is-done', 'src/askMain.ts',
     ' && kept.noEntry === null ? DONE',
     ' ? DONE',
     ['src/publicRecord.test.ts']),
    ('M458-a-market-with-an-entry-is-asked-again', 'src/askMain.ts',
     'else if (home !== null && hasEntry(home, pick))',
     'else if (false)',
     ['src/ask.test.ts']),
    ('M485-any-text-passes-for-a-blocks-hash', 'src/publicRecord.ts',
     'hash: z.string().regex(BLOCK_HASH),',
     'hash: z.string(),',
     ['src/publicRecord.test.ts']),
    ('M486-half-of-a-pair-gets-into-a-public-record', 'src/publicRecord.ts',
     'fieldsForm.refine(isWhole,',
     'fieldsForm.refine(() => true,',
     ['src/publicRecord.test.ts']),
    ('M487-a-byte-that-is-not-utf-8-is-read-as-another', 'src/publicRecord.ts',
     'const text = utf8Text(bytes);',
     "const text = bytes.toString('utf8');",
     ['src/publicRecord.test.ts']),
    ('M488-a-name-that-is-taken-passes-for-the-record', 'src/publicRecord.ts',
     'createFile(path, text) || hashAt(path) === sha256',
     'createFile(path, text) || true',
     ['src/publicRecord.test.ts']),
    ('M489-the-same-public-record-is-not-shared', 'src/publicRecord.ts',
     'createFile(path, text) || hashAt(path) === sha256',
     'createFile(path, text)',
     ['src/publicRecord.test.ts']),
    ('M520-a-name-with-a-part-more-is-an-entrys', 'src/entryCheck.ts',
     'return entryName(pick) === file ? pick : null;',
     'return pick;',
     ['src/entryCheck.test.ts']),
    ('M521-with-file-modes-others-may-write-the-home-folder', 'src/entryCheck.ts',
     "  if (othersWrite(home)) throw new Refused('OTHERS_WRITE_HOME');\n",
     '',
     ['src/entryCheck.test.ts']),
    ('M522-with-file-modes-others-may-write-the-folder-of-the-entries', 'src/entryCheck.ts',
     "  if (othersWrite(answers)) throw new Refused('OTHERS_WRITE_ANSWERS');\n",
     '',
     ['src/entryCheck.test.ts']),
    ('M523-with-file-modes-others-may-write-the-entry', 'src/entryCheck.ts',
     "  if (othersWrite(path)) throw new Refused('OTHERS_WRITE_ENTRY');\n",
     '',
     ['src/entryCheck.test.ts']),
    ('M524-with-links-a-name-that-leads-elsewhere-is-followed', 'src/entryCheck.ts',
     'if (lstatSync(path).isFile()) return',
     'if (statSync(path).isFile()) return',
     ['src/entryCheck.test.ts']),
    ('M525-a-text-of-any-length-is-read', 'src/entryCheck.ts',
     "  if (bytes.length === 0 || bytes.length > MOST_BYTES) throw new Refused('ENTRY_SIZE');\n",
     '',
     ['src/entryCheck.test.ts']),
    ('M526-an-entry-with-a-secret-is-signed', 'src/entryCheck.ts',
     "  if (redactSecretsInJson(text) !== text) throw new Refused('ENTRY_HOLDS_SECRET');\n",
     '',
     ['src/entryCheck.test.ts']),
    ('M527-an-entry-says-which-format-it-is-held-to', 'src/entryCheck.ts',
     'const { format, form } = FORMATS[kindOf(entrant)];',
     'const { format, form } = Object.values(FORMATS).find((each) => each.format === value.format) ?? FORMATS[kindOf(entrant)];',
     ['src/entryCheck.test.ts']),
    ('M528-other-bytes-of-the-same-fields-are-signed', 'src/entryCheck.ts',
     ' || orNull(() => heldText(form, value)) !== text',
     '',
     ['src/entryCheck.test.ts']),
    ('M529-the-name-may-say-another-pick', 'src/entryCheck.ts',
     "  if (decisionOf({ ...pick, game: String(said.game.id), market: said.market }) !== decisionOf(pick)) throw new Refused('ANOTHER_PICK');\n",
     '',
     ['src/entryCheck.test.ts']),
    ('M530-the-fault-of-the-list-is-not-said', 'src/entryCheck.ts',
     "  if (typeof rows === 'string') throw new Refused('ENTRANTS_LIST');\n",
     '',
     ['src/entryCheck.test.ts']),
    ('M531-an-entrant-with-no-row-is-signed-for', 'src/entryCheck.ts',
     "  if (row === undefined) throw new Refused('ENTRANT_NOT_LISTED');\n  if (row.address !== said.author)",
     '  if (row !== undefined && row.address !== said.author)',
     ['src/entryCheck.test.ts']),
    ('M532-a-row-counts-at-every-block', 'src/entryCheck.ts',
     'rowsAt(rows, said.read.block).find(',
     'rows.find(',
     ['src/entryCheck.test.ts']),
    ('M533-the-author-is-not-the-entrants-address', 'src/entryCheck.ts',
     "  if (row.address !== said.author) throw new Refused('ANOTHER_AUTHOR');\n",
     '',
     ['src/entryCheck.test.ts']),
    ('M534-the-rule-is-not-asked-again', 'src/entryCheck.ts',
     "  if (said.format === RULE_PICK && !isTakenBy(pick.entrant, said)) throw new Refused('NOT_WHAT_THE_RULE_TAKES');\n",
     '',
     ['src/entryCheck.test.ts']),
    ('M535-the-rules-other-side-is-signed', 'src/entryCheck.ts',
     ' && side === said.side',
     '',
     ['src/entryCheck.test.ts']),
    ('M536-an-entry-may-name-another-rule', 'src/entryCheck.ts',
     '  if (said.rule !== rule) return false;\n',
     '',
     ['src/entryCheck.test.ts']),
    ('M537-an-entry-may-name-other-rules', 'src/entryCheck.ts',
     'policyVersion === said.rules && ',
     '',
     ['src/entryCheck.test.ts']),
    ('M538-the-public-record-is-not-asked', 'src/entryCheck.ts',
     '  if (said.format === MODEL_PICK) holdToRecord(publicFolder(answers), pick, said, check.bytes);\n',
     '',
     ['src/entryCheck.test.ts']),
    ('M539-a-record-with-another-hash-will-do', 'src/entryCheck.ts',
     ' || kept.sha256 !== said.asked.record',
     '',
     ['src/entryCheck.test.ts']),
    ('M540-other-bytes-than-the-records-are-signed', 'src/entryCheck.ts',
     ' || !Buffer.from(made).equals(bytes)',
     '',
     ['src/entryCheck.test.ts']),
    ('M541-a-game-that-json-cannot-hold-has-a-pick', 'src/entryCheck.ts',
     ' || !Number.isSafeInteger(Number(game))',
     '',
     ['src/entryCheck.test.ts']),
    ('M550-a-providers-key-does-not-stop-the-pass', 'src/recordEntriesMain.ts',
     '    refuseProviderKeys(COMMAND);\n',
     '',
     ['src/recordEntries.test.ts']),
    ('M551-a-pass-with-nothing-open-goes-on', 'src/recordEntriesMain.ts',
     '    if (openFiles(run.home).length === 0) return DONE;\n',
     '',
     ['src/recordEntries.test.ts']),
    ('M552-an-entry-that-failed-a-check-is-signed', 'src/recordEntriesMain.ts',
     'if (entry.held !== null || said === null || pick === null) return;',
     'if (said === null || pick === null) return;',
     ['src/entryCheck.test.ts']),
    ('M553-one-entry-stops-the-others', 'src/recordEntriesMain.ts',
     '    tellSigned(run, entry);\n  } catch (error) {\n    holdBack(run, entry, error);\n',
     '    tellSigned(run, entry);\n  } catch (error) {\n    throw error;\n',
     ['src/recordEntries.test.ts']),
    ('M554-one-refusal-ends-the-signing', 'src/recordEntriesMain.ts',
     '  for (const entry of entries) await signAlone(run, entry);\n',
     '  for (const entry of entries) {\n    await signAlone(run, entry);\n    if (entry.held !== null) break;\n  }\n',
     ['src/entryCheck.test.ts', 'src/recordEntries.test.ts']),
    ('M555-a-signature-over-other-bytes-is-kept', 'src/recordEntriesMain.ts',
     'else if (entry.check.bytes?.equals(readFileSync(file.path)) !== true) {',
     'else if (false) {',
     ['src/recordEntries.test.ts']),
    ('M556-a-signature-of-another-entry-is-sent', 'src/recordEntriesMain.ts',
     ' || (older !== null && !isAbout(older, file.said))',
     '',
     ['src/recordEntries.test.ts']),
    ('M557-a-file-that-is-no-signature-is-written-over', 'src/recordEntriesMain.ts',
     "  return signedForm.safeParse(parsedJson(text)).data ?? 'no good';",
     '  return signedForm.safeParse(parsedJson(text)).data ?? (rmSync(signedPath(path)), null);',
     ['src/recordEntries.test.ts']),
    ('M558-a-signature-that-is-over-is-not-made-again', 'src/recordEntriesMain.ts',
     'older === null || entry.note.needsNewSignature',
     'older === null',
     ['src/recordEntries.test.ts']),
    ('M559-a-signature-is-made-at-every-pass', 'src/recordEntriesMain.ts',
     'older === null || entry.note.needsNewSignature',
     'true',
     ['src/recordEntries.test.ts']),
    ('M560-an-entry-that-held-a-secret-is-signed-later', 'src/recordEntriesMain.ts',
     '  if (entry.note.heldSecret) {',
     '  if (false) {',
     ['src/entryCheck.test.ts', 'src/recordEntries.test.ts']),
    ('M561-a-signature-with-no-later-end-takes-the-place', 'src/recordEntriesMain.ts',
     'else if (older === null || BigInt(end.signed.expiry) > BigInt(older.expiry)) keepSigned(',
     'else keepSigned(',
     ['src/recordEntries.test.ts']),
    ('M562-the-older-signature-is-lost', 'src/recordEntriesMain.ts',
     '      entry.note.keepOlder(older);\n',
     '',
     ['src/recordEntries.test.ts']),
    ('M563-a-signature-is-written-in-its-place-byte-by-byte', 'src/recordEntriesMain.ts',
     ("import { mkdirSync, readFileSync, statSync } from 'node:fs';", '} else if (!createFile(path, text)) {'),
     ("import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';", '} else if (writeFileSync(path, text) !== undefined) {'),
     ['src/recordEntries.test.ts']),
    ('M564-a-refused-entry-is-deleted', 'src/recordEntriesMain.ts',
     ("import { mkdirSync, readFileSync, statSync } from 'node:fs';", "    if (fault !== null) entry.held = heldBy('refused', fault);\n"),
     ("import { mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';",
      "    if (fault !== null) entry.held = heldBy('refused', fault);\n    if (fault !== null) rmSync(entry.path, { recursive: true });\n"),
     ['src/entryCheck.test.ts']),
    ('M565-a-signed-entry-gets-a-line-end', 'src/recordEntriesMain.ts',
     ("import { mkdirSync, readFileSync, statSync } from 'node:fs';", '    entry.signed = signed;\n'),
     ("import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';", "    entry.signed = signed;\n    appendFileSync(entry.path, '\\n');\n"),
     ['src/recordEntries.test.ts']),
    ('M566-a-pass-with-nothing-signed-runs-the-sender', 'src/recordEntriesMain.ts',
     '  if (given.length === 0 && !entries.some(',
     '  if (false && !entries.some(',
     ['src/recordEntries.test.ts']),
    ('M567-what-was-sent-is-not-followed', 'src/recordEntriesMain.ts',
     ' && !entries.some(({ note }) => note.wasGiven)',
     '',
     ['src/recordEntries.test.ts']),
    ('M568-an-entry-that-is-not-sent-has-no-line', 'src/recordEntriesMain.ts',
     '    if (line === undefined) tellHeld(run, entry);\n    else tellSent(',
     '    if (line !== undefined) tellSent(',
     ['src/entryCheck.test.ts', 'src/recordEntries.test.ts']),
    ('M569-an-entry-with-no-line-of-the-sender-has-none', 'src/recordEntriesMain.ts',
     "    tellSent(run, entry, line === null ? heldBy('waiting', fault) : standingIn(line), send);\n",
     '    if (line !== null) tellSent(run, entry, standingIn(line), send);\n',
     ['src/recordEntries.test.ts']),
    ('M570-a-line-is-said-at-every-pass', 'src/recordEntriesMain.ts',
     '  if (!note.isNew(event)) return;\n',
     '',
     ['src/recordEntries.test.ts']),
    ('M571-an-event-that-cannot-be-kept-is-not-said', 'src/recordEntriesMain.ts',
     'so the next pass says it again: ${describeError(error)}`);\n',
     'so the next pass says it again: ${describeError(error)}`);\n    return;\n',
     ['src/recordEntries.test.ts']),
    ('M572-a-second-pass-is-a-fault', 'src/recordEntriesMain.ts',
     'return error instanceof AnotherPass ? DONE : NOT_DONE;',
     'return NOT_DONE;',
     ['src/recordEntries.test.ts']),
    ('M573-a-name-that-is-no-entrys-is-printed', 'src/recordEntriesMain.ts',
     '(pickOfFile(file) === null ? sha256Hex(file) : file.slice(0, -ENTRY_ENDING.length))',
     'file.slice(0, -ENTRY_ENDING.length)',
     ['src/recordEntries.test.ts']),
    ('M574-sent-is-said-to-be-recorded', 'src/recordEntriesMain.ts',
     '({ event: state, reason, says: null, transactions, block })',
     "({ event: state === 'sent' ? 'recorded' : state, reason, says: null, transactions, block })",
     ['src/recordEntries.test.ts']),
    ('M575-the-home-folder-is-in-a-line', 'src/recordEntriesMain.ts',
     'const world = withoutValues(HIDDEN_SETTINGS, given);',
     'const world = given;',
     ['src/recordEntries.test.ts']),
    ('M580-the-exit-code-of-the-sender-is-not-held-to-its-line', 'src/entryRuns.ts',
     ' || exitCode !== SEND_EXIT[result.data.state]',
     '',
     ['src/recordEntries.test.ts']),
    ('M581-a-refused-run-proves-an-end', 'src/entryRuns.ts',
     ' || (isProved(read.state) && !canProve)',
     '',
     ['src/recordEntries.test.ts']),
    ('M582-recorded-needs-no-block', 'src/entryRuns.ts',
     "\n  .refine(({ state, block }) => !isProved(state) || block !== null, 'a proved state has its block');",
     ';',
     ['src/recordEntries.test.ts']),
    ('M583-a-line-of-another-entry-will-do', 'src/entryRuns.ts',
     '  if (entry !== name && !PLACE.test(entry)) return false;\n',
     '',
     ['src/recordEntries.test.ts']),
    ('M584-a-line-of-another-author-will-do', 'src/entryRuns.ts',
     '  return isAbout({ author, game, format }, said);\n',
     '  return true;\n',
     ['src/recordEntries.test.ts']),
    ('M585-recorded-needs-no-author', 'src/entryRuns.ts',
     'return !isProved(state);',
     'return true;',
     ['src/recordEntries.test.ts']),
    ('M586-the-exit-code-of-a-signature-is-not-held-to-its-line', 'src/entryRuns.ts',
     ' && end.exitCode === SIGN_EXIT.signed',
     '',
     ['src/recordEntries.test.ts']),
    ('M587-the-exit-code-of-a-refusal-is-not-held-to-its-line', 'src/entryRuns.ts',
     ' && end.exitCode === SIGN_EXIT.refused',
     '',
     ['src/recordEntries.test.ts']),
    ('M588-a-signature-of-another-author-is-kept', 'src/entryRuns.ts',
     ' && isAbout(signed.data, said)',
     '',
     ['src/recordEntries.test.ts']),
    ('M589-any-text-is-a-name-of-by-hands', 'src/entryRuns.ts',
     '.or(z.string().max(NAME_LENGTH).regex(/^[A-Za-z][A-Za-z0-9_]*$/))',
     '.or(z.string())',
     ['src/recordEntries.test.ts']),
    ('M590-any-text-is-an-entrys-name', 'src/entryRuns.ts',
     '    entry: calledForm,',
     '    entry: z.string(),',
     ['src/recordEntries.test.ts']),
    ('M591-the-words-of-by-hand-are-passed-on', 'src/entryRuns.ts',
     'const inSilence = (): void => undefined;',
     'const inSilence = (line: string): void => console.error(line);',
     ['src/recordEntries.test.ts']),
    ('M592-take-is-run', 'src/entryRuns.ts',
     "command: 'sign-entry', label",
     "command: 'take', label",
     ['src/recordEntries.test.ts']),
    ('M593-every-variable-is-handed-on', 'src/byHandRun.ts',
     'const environment: NodeJS.ProcessEnv = { ...settings,',
     'const environment: NodeJS.ProcessEnv = { ...process.env, ...settings,',
     ['src/recordEntries.test.ts']),
    ('M594-a-run-that-did-not-read-its-folder-proves-an-end', 'src/entryRuns.ts',
     ' && result.data.complete;',
     ';',
     ['src/recordEntries.test.ts']),
    ('M595-an-end-with-a-refusal-is-an-end', 'src/entryRuns.ts',
     "\n  .refine(({ state, refusal }) => (state === 'done') === (refusal === null), 'a run has a refusal unless it came to its end');",
     ';',
     ['src/recordEntries.test.ts']),
    ('M600-a-signature-that-was-sent-with-is-made-again-too-soon', 'src/entryNotes.ts',
     '(reason === SIGNATURE_EXPIRED && isUnused)',
     'reason === SIGNATURE_EXPIRED',
     ['src/recordEntries.test.ts']),
    ('M601-an-attempt-that-is-over-gets-no-new-signature', 'src/entryNotes.ts',
     'reason === ATTEMPT_OVER || ',
     '',
     ['src/recordEntries.test.ts']),
    ('M602-a-signature-past-its-end-is-not-made-again', 'src/entryNotes.ts',
     ' || (reason === SIGNATURE_EXPIRED && isUnused)',
     '',
     ['src/recordEntries.test.ts']),
    ('M603-a-new-signature-does-not-end-the-need-for-one', 'src/entryNotes.ts',
     'const since = events.slice(lastSigned + 1);',
     'const since = events;',
     ['src/recordEntries.test.ts']),
    ('M604-an-end-does-not-close-the-entry', 'src/entryNotes.ts',
     'if (!PROVED.some((proved) => proved === event.event)) return this.#keep();',
     'if (true) return this.#keep();',
     ['src/recordEntries.test.ts']),
    ('M605-a-damaged-file-is-written-over', 'src/entryNotes.ts',
     '    if (this.#isDamaged) throw new Error(',
     '    if (false) throw new Error(',
     ['src/recordEntries.test.ts']),
    ('M606-a-damaged-file-is-deleted-at-the-end', 'src/entryNotes.ts',
     'if (!this.#isDamaged) rmSync(',
     'rmSync(',
     ['src/recordEntries.test.ts']),
    ('M607-another-transaction-is-nothing-new', 'src/entryNotes.ts',
     'JSON.stringify([event, reason, transactions])',
     'JSON.stringify([event, reason])',
     ['src/recordEntries.test.ts']),
    ('M608-only-an-entry-with-a-known-transaction-is-followed', 'src/entryNotes.ts',
     'some(({ times }) => times.sendStarted !== null)',
     'some(({ transactions }) => transactions.length > 0)',
     ['src/recordEntries.test.ts']),
]




def sha(path):
    with io.open(path, 'rb') as handle:
        return hashlib.sha256(handle.read()).hexdigest()


def run(files):
    """Run a test subset. Returns 'PASS' | 'FAIL' | 'HUNG'."""
    cmd = 'npx tsx --test ' + ' '.join(files)
    proc = subprocess.Popen(
        cmd, cwd=REPO, shell=True,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        return 'PASS' if proc.wait(timeout=TIMEOUT) == 0 else 'FAIL'
    except subprocess.TimeoutExpired:
        subprocess.run(['taskkill', '/F', '/T', '/PID', str(proc.pid)],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            proc.wait(timeout=30)
        except subprocess.TimeoutExpired:
            pass
        return 'HUNG'


def main():
    only = sys.argv[1:] or None
    results = []

    ids = {row[0] for row in MUTANTS}
    unknown = [name for name in only or [] if name not in ids]
    if unknown:
        sys.exit('REFUSING: no row has the id %s' % ', '.join(map(repr, unknown)))

    # M0: the no-mutation control. If the suite is not green to begin with,
    # every "killed" verdict below is meaningless.
    control_files = sorted({f for m in MUTANTS for f in m[4]})
    print('M00-control (no mutation): ', end='', flush=True)
    control = run(control_files)
    print(control, flush=True)
    if control != 'PASS':
        sys.exit('REFUSING: the unmutated suite is not green; no verdict is trustworthy')

    for mid, relpath, needle, replacement, files in MUTANTS:
        if only and mid not in only:
            continue
        path = os.path.join(REPO, relpath)
        original = io.open(path, encoding='utf-8', newline='').read()
        before = sha(path)
        # A mutant may carry SEVERAL edits, so a guard that is shadowed by
        # another guard can still be scored: disable both and see whether
        # anything notices. A single-edit mutant on the shadowed one is
        # equivalent by construction and would only ever report SURVIVED.
        edits = needle if isinstance(needle, tuple) else (needle,)
        swaps = replacement if isinstance(replacement, tuple) else (replacement,)
        if len(edits) != len(swaps):
            print('%-42s INVALID (edit/replacement arity)' % mid, flush=True)
            results.append((mid, 'INVALID'))
            continue
        mutated = original
        failed = None
        for edit, swap in zip(edits, swaps):
            # The needle is written with \n; the tree may be CRLF. Try both, and
            # never fall back to a partial match.
            for candidate in (edit, edit.replace('\n', '\r\n')):
                if mutated.count(candidate) == 1:
                    nl = '\r\n' if '\r\n' in candidate else '\n'
                    mutated = mutated.replace(candidate, swap.replace('\n', nl))
                    break
            else:
                failed = mutated.count(edit) + mutated.count(edit.replace('\n', '\r\n'))
                break
        if failed is not None:
            print('%-42s INVALID (an edit matched %d times)' % (mid, failed), flush=True)
            results.append((mid, 'INVALID'))
            continue
        try:
            io.open(path, 'w', encoding='utf-8', newline='').write(mutated)
            if sha(path) == before:
                print('%-42s INVALID (file unchanged)' % mid, flush=True)
                results.append((mid, 'INVALID'))
                continue
            outcome = run(files)
            verdict = {'FAIL': 'KILLED', 'PASS': 'SURVIVED', 'HUNG': 'HUNG'}[outcome]
            print('%-42s %s' % (mid, verdict), flush=True)
            results.append((mid, verdict))
        finally:
            io.open(path, 'w', encoding='utf-8', newline='').write(original)
            assert sha(path) == before, 'restore failed for %s' % relpath

    print('')
    for verdict in ('KILLED', 'SURVIVED', 'INVALID', 'HUNG'):
        names = [m for m, v in results if v == verdict]
        print('%-9s %d%s' % (verdict, len(names), (': ' + ', '.join(names)) if names and verdict != 'KILLED' else ''))


if __name__ == '__main__':
    main()
