# Develop and test

```bash
npm test              # graph, normalizer, renderer and end-to-end render tests (Node)
npm run test:pwsh     # discovery tests with Pester; no Azure access, uses fixtures
npm run doctor        # checks Node, Archify, the icon package and discovery readiness
```

GitHub Actions runs `npm test`, `npm run demo` and `npm run demo -- -Full` on Ubuntu, macOS and Windows (Node 24, plus Node 20 and 26 on Ubuntu), and the Pester tests on all three, on every push to `main` and every pull request. Each run uploads its demo output as an artifact ([.github/workflows/ci.yml](../.github/workflows/ci.yml)). CI uses no cloud credentials.

The [wiki](https://github.com/CloudSpartanLabs/SpartanAtlas/wiki) is generated from `docs/` on every push to `main` ([.github/workflows/wiki.yml](../.github/workflows/wiki.yml)). Edit the files in `docs/`, not the wiki.

The [live samples](https://cloudspartanlabs.github.io/SpartanAtlas/) are `demo/`, published on every push to `main` that changes it ([.github/workflows/pages.yml](../.github/workflows/pages.yml)). After changing the renderer or the samples, run `npm run demo:publish` with the icon package installed and commit `demo/`.

How to contribute is in [CONTRIBUTING.md](../CONTRIBUTING.md).
