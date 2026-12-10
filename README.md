# Taylor Amarel Research, Benchmarks & Open Datasets Hub

**Author:** Taylor Amarel (Teleion Labs Incorporated, Pennsylvania, USA) | **License:** MIT | **Live Hub:** [https://amarel-taylor-scott.github.io/](https://amarel-taylor-scott.github.io/)  
**Benchmarks Domain:** [https://benchmarks.teleionlabs.com/](https://benchmarks.teleionlabs.com/) | **Contact:** `taylor@teleionlabs.com` | `amarel.taylor.s@gmail.com`

This repository publishes the ranked Principal Investigator portfolio portal for Taylor Amarel and Teleion Labs Incorporated, indexing five Harbor 0.20.0 agent-verification repositories, six two-column arXiv-style technical reports (`TR 2026-01` through `TR 2026-06`, 20 verified PDFs), 101,896 privacy-audited Apache Parquet dataset rows, live Cloudflare Edge verification studios, and 42 open-source 3D, CAD, engineering, and MCP directory repositories.

## Ranked Flagship Repositories

| Priority | Repository | Live Portal | Scope |
|---|---|---|---|
| 1 | [matrixbench-5axis-harbor](https://github.com/Amarel-Taylor-Scott/matrixbench-5axis-harbor) | [Portal](https://amarel-taylor-scott.github.io/matrixbench-5axis-harbor/) | 5-outcome counterfactual Harbor 0.20.0 benchmark suite & PACER-MoE verification harness |
| 2 | [harbor-audit-shield](https://github.com/Amarel-Taylor-Scott/harbor-audit-shield) | [Docs](https://amarel-taylor-scott.github.io/harbor-audit-shield/) | Zero-dependency MIT container-isolation linter and CI gate for Harbor benchmarks |
| 3 | [teleion-open-engineering-and-safety-datasets](https://github.com/Amarel-Taylor-Scott/teleion-open-engineering-and-safety-datasets) | [Kaggle](https://www.kaggle.com/datasets/taylorsamarel/fieldops-matrixbench-v2-open-datasets) | 101,896 zero-PII Apache Parquet rows across 12 datasets plus SHA-256 receipts |
| 4 | [ai-safety-papers-and-monographs-2026](https://github.com/Amarel-Taylor-Scott/ai-safety-papers-and-monographs-2026) | [Reading Room](https://amarel-taylor-scott.github.io/ai-safety-papers-and-monographs-2026/) | Six two-column `STIXGeneral` technical reports (`TR 2026-01`..`06`) and 20 verified PDFs |
| 5 | [duecare](https://github.com/TaylorAmarelTech/duecare) & [bq-entity-resolution](https://github.com/TaylorAmarelTech/bq-entity-resolution) | [app.teleionlabs.com](https://app.teleionlabs.com/matrixbench) | 74,640 cross-border labor compliance scenarios & SQL entity-resolution engine |

Featured open-source directories (`42` live registries): [open-source-3d-cad-directory](https://github.com/Amarel-Taylor-Scott/open-source-3d-cad-directory) (64 programs), [open-source-engineering-programs-directory](https://github.com/Amarel-Taylor-Scott/open-source-engineering-programs-directory) (57 programs), [mcp-servers-directory](https://github.com/Amarel-Taylor-Scott/mcp-servers-directory), [ai-agent-skills-directory](https://github.com/Amarel-Taylor-Scott/ai-agent-skills-directory), and [ai-benchmarks-directory](https://github.com/Amarel-Taylor-Scott/ai-benchmarks-directory).

## 2026 Technical Report Series (`TR 2026-01` through `TR 2026-06`)

- **`TR 2026-01`:** [FieldOps-MatrixBench v2: Five-Outcome Counterfactual Matrix & Container Isolation](https://benchmarks.teleionlabs.com/FieldOps_MatrixBench_v2_ArXiv_Technical_Report_2026.pdf)
- **`TR 2026-02`:** [When Inference-Time Verification Works and Fails: Recursive PACER-MoE with Deterministic Micro-Experts](https://benchmarks.teleionlabs.com/Recursive_PACER_MoE_Deterministic_Verification_2026.pdf)
- **`TR 2026-03`:** [Degree-Guarded Graph Blocking for Adversarial Entity Resolution: Preventing Commercial-Hub Hairballs](https://benchmarks.teleionlabs.com/Hub_Guarded_Adversarial_Entity_Resolution_2026.pdf)
- **`TR 2026-04`:** [Harbor Audit Shield: Fail-Closed Static and Dynamic Container Isolation Governance](https://benchmarks.teleionlabs.com/Harbor_Audit_Shield_Container_Governance_2026.pdf)
- **`TR 2026-05`:** [Deterministic Cognitive Execution Graphs and Six-Supervisor Quorum Governance](https://benchmarks.teleionlabs.com/Deterministic_Cognitive_Execution_Graphs_2026.pdf)
- **`TR 2026-06`:** [Adversarial Red Teaming for Migrant-Worker Protection and Cross-Border Labor Compliance](https://benchmarks.teleionlabs.com/Migrant_Worker_Labor_Red_Teaming_2026.pdf)

## Live Cloudflare Edge Verification Studios

- **MatrixBench Explorer:** [https://app.teleionlabs.com/matrixbench](https://app.teleionlabs.com/matrixbench)
- **Cognitive Execution Graph Studio (Edge v55):** [https://app.teleionlabs.com/procedures-graph](https://app.teleionlabs.com/procedures-graph)
- **Engineering Corpus Forge:** [https://app.teleionlabs.com/corpus-forge](https://app.teleionlabs.com/corpus-forge)
- **Field Scenarios & Rule Kernel:** [https://app.teleionlabs.com/field-scenarios](https://app.teleionlabs.com/field-scenarios) | [https://app.teleionlabs.com/rules](https://app.teleionlabs.com/rules)

Probe the live Edge supervisor API directly:

```bash
curl -fsSL -X POST https://app.teleionlabs.com/api/v1/procedures-graph/compile-and-supervise \
  -H 'Content-Type: application/json' \
  -d '{"sop_id":"SOP-01","missing_evidence":false,"safety_breach":false}'
```

## Local Preview & Live Endpoint Verification

Clone the repository and preview the static portal locally:

```bash
git clone https://github.com/Amarel-Taylor-Scott/Amarel-Taylor-Scott.github.io.git
cd Amarel-Taylor-Scott.github.io
python3 -m http.server 8080
```

Verify HTTP 200 status across the GitHub Pages hub and custom-domain Cloudflare Edge mirror:

```bash
for url in \
  https://amarel-taylor-scott.github.io/ \
  https://benchmarks.teleionlabs.com/ \
  https://benchmarks.teleionlabs.com/papers/ \
  https://amarel-taylor-scott.github.io/matrixbench-5axis-harbor/ \
  https://amarel-taylor-scott.github.io/harbor-audit-shield/; do
  code=$(curl -s -o /dev/null -w "%{http_code}" "$url")
  echo "$code $url"
done
```

Verify HTML landmark structure, zero `Inter` font references, and zero left-border accent rails locally:

```python
from pathlib import Path
import re

html = Path("index.html").read_text(encoding="utf-8")
assert "<main" in html and "<header" in html and "<footer" in html
assert "'Inter'" not in html and "Inter," not in html
assert not re.search(r"border-left:\s*[34]px\s+solid", html)
print("PORTFOLIO_HTML_DESIGN_GATE_PASS")
```

## Design System & Accessibility Contract

This site follows [`DESIGN.md`](DESIGN.md) (warm parchment `#F7F6F3` surface, ink-blue `#1B365D` primary accent, Charter serif headings, SF Pro / system sans body, zero `Inter`, zero decorative left-border rails, zero horizontal overflow across 1440px, 768px, and 390px viewports, and keyboard skip-link navigation).

Inspect the key visual tokens declared in `index.html`:

```bash
grep -n -- '--bg:\|--accent:\|--serif:' index.html
```

Check that every internal relative asset link resolves cleanly:

```python
from pathlib import Path

for name in ["index.html", "404.html", "favicon.ico", "DESIGN.md", ".nojekyll"]:
    assert Path(name).exists(), f"Missing {name}"
print("STATIC_ASSETS_OK")
```

## Repository Layout & Continuous Integration

```text
Amarel-Taylor-Scott.github.io/
├── .github/
│   ├── ISSUE_TEMPLATE/        # Bug report & enhancement YAML forms
│   └── workflows/             # Automated HTML, design-token, and governance CI
├── CITATION.cff               # Machine-readable CFF 1.2.0 portfolio citation
├── CONTRIBUTING.md            # Verification commands and PR checklist
├── DESIGN.md                  # Visual, typography, and layout contract
├── LICENSE                    # MIT License
├── SECURITY.md                # Private security and PII disclosure policy
├── 404.html                   # Clean fallback error page
└── index.html                 # Static PI portfolio & ranked research hub
```

## Governance & Responsible Disclosure

Licensed under the MIT License ([`LICENSE`](LICENSE)). See [`SECURITY.md`](SECURITY.md) for private security or PII reporting and [`CONTRIBUTING.md`](CONTRIBUTING.md) for local verification commands.

## Citation

```bibtex
@misc{amarel2026portfolio,
  author       = {Taylor Amarel},
  title        = {Teleion Labs Research Portfolio: Harbor Benchmarks, Verification Harnesses, and Open Safety Datasets},
  howpublished = {\url{https://amarel-taylor-scott.github.io/}},
  year         = {2026},
  month        = {December}
}
```
