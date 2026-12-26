'use strict';
// A provider prefix followed by plain words is a name, not a credential. Every
// rule below once removed such names; a generated body has an uppercase letter
// (or, for Octopus Deploy, a digit; an Airtable secret may also be all hex).
const test = require('node:test');
const assert = require('node:assert/strict');
const { inspect } = require('../src/guard');

const snake = (n) => 'search_client_configuration_reference_module_for_the_landing_queue_page'.repeat(3).slice(0, n - 1) + 'x';
const joined = (n) => snake(n + 60).replaceAll('_', '').slice(0, n);

test('guard: ordinary names after a provider prefix stay readable', () => {
  for (const name of [
    'figd_' + snake(48), 'cfoat_' + snake(40), 'sbp_fc' + snake(40), 'NRAK-' + joined(27), 'nfp_' + snake(36),
    'sl.' + snake(60), 'fm2_' + snake(60), 'pat' + joined(14) + '.' + snake(64), 'tr_prod_' + snake(40),
    'tr_stg_' + snake(40), 'pcsk_label_' + joined(63), 'pplx-' + joined(48), 'pnu_' + joined(36),
    'pscale_tkn_' + snake(40), 'pscale_pw_' + snake(40), 'glc_' + joined(40), 'glc_src/components/dashboard/landing/index',
    'API-' + joined(26).toUpperCase(), 'gloas-' + snake(64), 'glagent-' + snake(50), 'glsoat-' + snake(20),
    'glft-' + snake(20), 'glimt-' + snake(25), 'glffct-' + snake(20), 'glwt-' + snake(40),
  ]) {
    const text = `see ${name} here`;
    assert.equal(inspect(text).text, text, name);
  }
});

test('guard: an Airtable token with an all-hex secret is removed', () => {
  assert.equal(inspect('pat' + 'Ab3xYz9'.repeat(2) + '.' + 'a1b2c3d4'.repeat(8)).text, '[Airtable personal access token removed]');
});

test('guard: repeated prefixes do not make the scan slow', () => {
  for (const unit of ['fm2_a/', 'glc_a/', 'glc_a+', 'sl.a ', 'pscale_pw_a ', 'https://a.blob.core.windows.net/x?', 'https://a.blob.core.windows.net/x?a&', 'a://b:', '"Cookie: a', 'X-API-Key: ', 'X-Amz-Signature=']) {
    const text = unit.repeat(Math.ceil(150_000 / unit.length));
    const started = process.hrtime.bigint();
    inspect(text);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(ms < 2000, `${unit}: ${Math.round(ms)} ms`);
  }
});
