# Demo project for Advisory Range Check

Lockfiles of a made-up project, pinned to real releases that real GitHub advisories show as **not affected**
while the advisory's machine range says they **are**. Scan this folder from the app:
`https://github.com/phlppgdfry/advisory-range-check/tree/master/demo`

| File | Pinned release | Advisory | Page shows | Fixed in |
|---|---|---|---|---|
| composer.lock | codeigniter4/framework 4.7.2 | GHSA-2gr4-ppc7-7mhx (critical) | < 4.7.2 | 4.7.3 |
| requirements.txt | langflow 1.8.3 | GHSA-vwmf-pq79-vjvx (critical) | <= 1.8.2 | 1.9.0 |
| go.mod | github.com/bank-vaults/vault-secrets-webhook v1.23.0 | GHSA-r2v3-8gwf-7ghm (critical) | <= 1.22.2 | 1.23.1 |
| package-lock.json | @enclave-vm/core 2.11.0 | GHSA-f229-3862-4942 (critical) | <= 2.10.1 | 2.11.1 |

Do not install these versions; they are vulnerable on purpose.
