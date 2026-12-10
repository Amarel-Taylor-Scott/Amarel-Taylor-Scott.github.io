# Contributing to `Amarel-Taylor-Scott.github.io`

Thank you for contributing to `Amarel-Taylor-Scott.github.io`. All contributions are reviewed for factual accuracy, reproducibility, zero personally identifiable information (PII), and clean continuous-integration checks.

## Scope

Contributions are welcome for accessibility improvements, broken-link fixes, and clean responsive design refinements following `DESIGN.md`.

## Local Setup & Verification

Before opening a pull request, run the local verification commands cleanly:

```bash
python3 -c "from pathlib import Path; h=Path('index.html').read_text(); assert '<main' in h and 'Inter,' not in h; print('PORTFOLIO_OK')"
```

## Pull Request Standards

1. Keep diffs minimal and focused on one logical change per pull request.
2. Do not introduce hardcoded operational magic literals where declarative configuration grids govern thresholds or rules.
3. Keep all public prose in clear standard technical English (avoid promotional adjectives and em dashes).
4. Confirm zero personal data, zero API keys, and zero sealed private holdout paths appear anywhere in the diff.
5. Reference any related issue number or technical report (`TR 2026-01` through `TR 2026-05`) in the PR summary.

## Contact

For benchmark co-design, dataset errata, or research collaboration, contact **Taylor Amarel** at `taylor@teleionlabs.com`.
